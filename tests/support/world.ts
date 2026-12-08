// A machine in memory for the workflows to act on: repositories with their git
// facts, the Trash, archives, and what the owner was told. The real store runs
// on an in-memory SQLite database; the clock is a TestClock.
import { branchesLayer, gitLayer } from "./worldGit.ts";
import { MachineId, type MachineIdentity } from "../../src/domain/machineIdentity.ts";
import { Machine } from "../../src/system/Machine.ts";
import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { Effect, Layer, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { CommandFailed } from "../../src/errors.ts";
import { resolveConfig } from "../../src/domain/config.ts";
import { type ConfigFile } from "../../src/domain/configFile.ts";
import { type SectionKey, sections } from "../../src/engine/drivers/manifest.ts";
import {
  AbsolutePath,
  BundleId,
  Bytes,
  DAY_SECONDS,
  EpochSeconds,
  SessionId,
  Sha256Hex,
} from "../../src/domain/primitives.ts";
import type { Volume } from "../../src/domain/measure.ts";
import type { RunningPart } from "../../src/domain/running.ts";
import { nowSeconds } from "../../src/system/clock.ts";
import type { Availability } from "../../src/strategy/availability.ts";
import type { MergedPull, PullRequestState } from "../../src/strategy/PullRequests.ts";
import type { SystemVolume } from "../../src/strategy/DiskUsage.ts";
import { Apps, appName } from "../../src/system/Apps.ts";
import { Archiver } from "../../src/system/Archiver.ts";
import { Disk } from "../../src/system/Disk.ts";
import { Lock } from "../../src/system/Lock.ts";
import { AppControl, type QuitOutcome } from "../../src/system/AppControl.ts";
import { Messenger } from "../../src/system/Messenger.ts";
import type { MeasureEvent } from "../../src/domain/measurePhase.ts";
import { Progress } from "../../src/system/Progress.ts";
import { Place } from "../../src/system/Place.ts";
import { Settings } from "../../src/system/Settings.ts";
import { Store } from "../../src/store/Store.ts";
import { strategyLayers } from "./strategies.ts";
import { engineLayers, type FakeEngine, fakeEngine } from "./engine.ts";
import { archivesDriver } from "../../src/engine/drivers/archives/driver.ts";
import { reposDriver } from "../../src/engine/drivers/repos/driver.ts";
import type { Sized } from "../../src/engine/walker.ts";
import { HOME } from "./constants.ts";

// What a step does: its kind (RemoveWorktree, TrashRepo, …), a driver's
// action or the one a legacy step was.
export const kindOf = (step: { readonly spec: { readonly kind: string } }): string =>
  step.spec.kind;
export const WORKSPACE = `${HOME}/Workspace`;
export const DAY = DAY_SECONDS;
// 2026-12-01T00:00:00Z
export const START = 1_796_083_200;

export interface FakeRepo {
  readonly path: string;
  lastActivity: number;
  head: string | null;
  dirty: boolean;
  bytes: number;
  artifacts: Array<string>;
  hasRemote: boolean;
  // For a linked worktree: its main repository and branch.
  main?: string;
  branch?: string;
}

const failed = (command: string, message: string) => new CommandFailed({ command, message });

export const FIGMA = BundleId.make("com.figma.Desktop");

export const configFile: ConfigFile = {
  repos: {
    roots: ["~/Workspace", "~/Documents"],
    archive_roots: ["~/Workspace"],
    archive_dir: "~/Archive/repos",
    keep: ["~/Workspace/precious"],
    delete: { paths: ["~/Workspace/tutorials/*"], names: ["test-*"] },
    archive_days: 90,
    worktree_days: 30,
    artifact_days: 30,
  },
  apps: { keep: [FIGMA], unused_days: 90 },
};

// A change to config.json: a global key replaced, a section's keys merged into it.
export type ConfigEdit = {
  readonly [K in keyof ConfigFile]?: K extends SectionKey
    ? Partial<NonNullable<ConfigFile[K]>>
    : ConfigFile[K];
};

export const edited = (file: ConfigFile, change: ConfigEdit): ConfigFile =>
  Object.fromEntries(
    Object.entries({ ...file, ...change }).map(([key, value]) => {
      const before: unknown = file[key as keyof ConfigFile];
      return Object.hasOwn(sections, key) && typeof before === "object" && key in change
        ? [key, { ...before, ...(value as object) }]
        : [key, value];
    }),
  ) as ConfigFile;

export const config = resolveConfig(configFile, HOME);

export interface FakeApp {
  lastUsed: number | null;
  modified: number;
  bytes: number;
  // Its CFBundleIdentifier; com.example.<name> unless given, null for none.
  bundleId?: string | null;
}

// The bundle id the fake app reports.
export const bundleIdOf = (path: string, app: FakeApp | undefined) => {
  if (app === undefined || app.bundleId === null) return null;
  return BundleId.make(app.bundleId ?? `com.example.${appName(path)}`);
};

// The platform tools, as a test scripts them: how full the disk is, which pull
// requests were merged.
export interface FakeTools {
  volume: Volume | null;
  pullRequests: Availability;
  readonly mergedPulls: Map<string, Array<MergedPull>>;
  // Pull requests open or closed without merging, by repository.
  readonly otherPulls: Map<string, Array<PullRequestState>>;
  // The startup disk's other volumes.
  systemVolumes: ReadonlyArray<SystemVolume>;
}

const absent = (reason: string): Availability => ({ _tag: "Unsupported", reason });

export class World {
  // The machine it runs on.
  machine: MachineIdentity = MACHINE;
  // What a command reported of its phases, in order.
  readonly progress: Array<MeasureEvent> = [];
  // Every folder read to size it (each one `du` would read), in order.
  readonly sized: Array<string> = [];
  // Every time the installed apps, Docker's usage or the simulator devices
  // were listed.
  readonly listed: Array<"apps" | "docker" | "devices"> = [];
  // Folders that cannot be fingerprinted (gone while being read, say).
  readonly unprintable = new Set<string>();
  // The engine's drivers and the machine they see (support/engine.ts): the
  // repositories' drivers, over this world's repositories.
  readonly engine: FakeEngine = {
    ...fakeEngine(HOME),
    drivers: [reposDriver, archivesDriver],
    world: { sizeOf: (path) => sizedInWorld(this, path), list: (dir) => listedInWorld(this, dir) },
  };
  readonly tools: FakeTools = {
    volume: {
      totalBytes: Bytes.make(1_000_000_000),
      availableBytes: Bytes.make(250_000_000),
      purgeableBytes: Bytes.make(0),
    },
    pullRequests: absent("no fake host"),
    mergedPulls: new Map(),
    otherPulls: new Map(),
    systemVolumes: [],
  };
  // Folders and files besides repositories and apps (a store, a runtime
  // version, an archive), with their bytes.
  readonly folders = new Map<string, number>();
  readonly files = new Map<string, number>();
  readonly repos = new Map<string, FakeRepo>();
  readonly trash: Array<string> = [];
  // Every move to the Trash, with the time and whether an archive of it existed.
  readonly trashLog: Array<{ path: string; at: number; archived: boolean }> = [];
  // The model's idea of now, for the trash log.
  now = START;
  readonly archives = new Map<string, FakeRepo>();
  // What each session was told, in order, and the sessions a run created.
  readonly told: Array<{ session: string; description: string; text: string; ask: boolean }> = [];
  readonly sessions: Array<{
    id: string;
    title: string;
    directory: string;
  }> = [];
  readonly gcs: Array<string> = [];
  // Worktrees whose folder was deleted behind git's back.
  readonly vanished = new Set<string>();
  // Installed apps, their sizes, and every app whose icon was read.
  readonly apps = new Map<string, FakeApp>();
  // config.json as it is now; a test may change it while a run is open.
  file: ConfigFile = configFile;
  // Apps only an administrator may move, and apps open now.
  readonly appsNeedingPassword = new Set<string>();
  readonly running = new Set<string>();
  // What runs the cleanup (Place.running): a test puts the running install in a repository.
  runningParts: Array<RunningPart> = [];
  readonly iconsRead: Array<string> = [];
  // Git's branches by repository: local ones at their heads, the ones on its
  // remote `origin`, the branches with a stash entry and the remote's default.
  // Which commits are ancestors of which: descendant → its ancestors.
  // Every branch deleted, in order: `local <branch>` or `origin <branch>`.
  readonly branches = new Map<string, Map<string, string>>();
  readonly remoteBranches = new Map<string, Map<string, string>>();
  readonly stashes = new Map<string, Array<string>>();
  readonly defaultBranches = new Map<string, Array<string>>();
  readonly ancestors = new Map<string, Set<string>>();
  readonly branchLog: Array<string> = [];
  // Called each time a workflow takes the lock (a run's planning, its
  // continuing): a test changes the world between two of them.
  onLock: (taken: number) => void = () => {};
  locksTaken = 0;
  // How many times the scan roots were walked for repositories.
  walks = 0;
  // Quitting apps, as the owner asked: what each quit did (none: it quit),
  // and every app asked to quit and simulator shutdown, in order.
  quitting: (bundleId: string) => QuitOutcome = () => ({ _tag: "Quit" });
  // Where macOS says the app with this id is (null: it does not know it).
  bundlePathOf: (bundleId: string) => string | null = () => null;
  readonly controlled: Array<string> = [];

  add(path: string, idleDays: number, now: number, extra: Partial<FakeRepo> = {}) {
    const repo: FakeRepo = {
      path,
      lastActivity: now - idleDays * DAY,
      head: createHash("sha1").update(path).digest("hex"),
      dirty: false,
      bytes: 10_000,
      artifacts: [],
      hasRemote: true,
      ...extra,
    };
    this.repos.set(path, repo);
    return repo;
  }

  repo(path: string): Effect.Effect<FakeRepo, CommandFailed> {
    const repo = this.repos.get(path);
    return repo === undefined
      ? Effect.fail(failed(`git -C ${path}`, "not a repository"))
      : Effect.succeed(repo);
  }
}

const artifactOwner = (world: World, path: string) =>
  [...world.repos.values()].find((repo) => repo.artifacts.includes(path));

// What the walker finds at a path of this world: a repository, an app, a
// folder or file, a build product; nothing else is there.
const sizedInWorld = (world: World, path: string): Sized => {
  const there =
    world.repos.has(path) ||
    world.apps.has(path) ||
    world.folders.has(path) ||
    world.files.has(path) ||
    artifactOwner(world, path) !== undefined;
  return there
    ? { _tag: "Measured", bytes: Bytes.make(bytesAt(world, path)), complete: true }
    : { _tag: "Missing" };
};

// What a folder of this world lists: a repository holds .git and a
// package.json (its projects are Node's), and the folders down to each build
// product it has.
const listedInWorld = (world: World, dir: string): ReadonlyArray<string> => {
  const own = world.repos.has(dir) ? [".git", "package.json"] : [];
  const below = [...world.repos.values()]
    .flatMap((repo) => repo.artifacts)
    .filter((path) => path.startsWith(`${dir}/`))
    .map((path) => path.slice(dir.length + 1).split("/")[0] ?? "");
  return [...new Set([...own, ...below])];
};

const bytesAt = (world: World, path: string) =>
  world.repos.get(path)?.bytes ??
  world.apps.get(path)?.bytes ??
  world.folders.get(path) ??
  world.files.get(path) ??
  (artifactOwner(world, path) ? 1000 : 0);

const sizeOf = (world: World, path: string) => {
  world.sized.push(path);
  return Bytes.make(bytesAt(world, path));
};

// What the folder holds as the fake knows it; null when it is not there.
const printOf = (world: World, path: string) => {
  const holder = world.repos.get(path) ?? artifactOwner(world, path);
  if (holder === undefined || world.unprintable.has(path)) return null;
  const seen = JSON.stringify({ ...holder, at: path, bytes: bytesAt(world, path) });
  return Sha256Hex.make(createHash("sha256").update(seen).digest("hex"));
};

const diskLayer = (world: World) =>
  Layer.succeed(Disk, {
    findRepos: (roots) =>
      Effect.sync(() => {
        world.walks += 1;
        return [...world.repos.values()]
          .filter((repo) => roots.some((root) => repo.path.startsWith(`${root}/`)))
          .map((repo) => ({ path: AbsolutePath.make(repo.path), linked: repo.main !== undefined }))
          .toSorted((a, b) => a.path.localeCompare(b.path));
      }),
    subdirectories: (path) =>
      Effect.sync(() => {
        const inside = [...world.repos.keys()].filter((repo) => repo.startsWith(`${path}/`));
        const children = inside.map(
          (repo) => `${path}/${repo.slice(path.length + 1).split("/")[0]}`,
        );
        return [...new Set(children)].toSorted().map((dir) => AbsolutePath.make(dir));
      }),
    files: (path) =>
      Effect.sync(() =>
        [...world.files]
          .filter(([file]) => dirname(file) === path)
          .map(([file, bytes]) => ({
            path: AbsolutePath.make(file),
            bytes: Bytes.make(bytes),
            modifiedAt: EpochSeconds.make(START),
          }))
          .toSorted((a, b) => a.path.localeCompare(b.path)),
      ),
    size: (path) => Effect.sync(() => sizeOf(world, path)),
    // The folder includes its inner folders, as `du` counts them.
    sizeTree: (root, inner) =>
      Effect.sync(() => ({
        gross: sizeOf(world, root),
        inner: new Map(inner.map((path) => [path, sizeOf(world, path)])),
      })),
    fingerprint: (path) => Effect.sync(() => printOf(world, path)),
    exists: (path) =>
      Effect.sync(
        () =>
          world.repos.has(path) ||
          world.apps.has(path) ||
          world.folders.has(path) ||
          world.files.has(path) ||
          artifactOwner(world, path) !== undefined,
      ),
    removeTree: (path) =>
      Effect.sync(() => {
        const owner = artifactOwner(world, path);
        if (owner !== undefined) owner.artifacts = owner.artifacts.filter((a) => a !== path);
      }),
    trash: (path) =>
      (world.folders.has(path) ? Effect.void : Effect.asVoid(world.repo(path))).pipe(
        Effect.map(() => {
          const archived = [...world.archives.values()].some((archive) => archive.path === path);
          world.trashLog.push({ path, at: world.now, archived });
          world.repos.delete(path);
          world.folders.delete(path);
          world.trash.push(path);
          return [{ path, trashed: AbsolutePath.make(`${HOME}/.Trash/${basename(path)}`) }];
        }),
      ),
  });

const shaOf = (file: string) => Sha256Hex.make(createHash("sha256").update(file).digest("hex"));

const archiverLayer = (world: World) =>
  Layer.succeed(Archiver, {
    create: (repo, file) =>
      world.repo(repo).pipe(
        Effect.map((found) => {
          world.archives.set(file, { ...found, artifacts: [] });
          return { sha256: shaOf(file), bytes: Bytes.make(100) };
        }),
      ),
    verify: (file, _top, sha256) =>
      world.archives.has(file) && shaOf(file) === sha256
        ? Effect.void
        : Effect.fail(failed(`verify ${file}`, "missing or changed")),
    extract: (file) =>
      Effect.sync(() => {
        const archived = world.archives.get(file);
        if (archived !== undefined) world.repos.set(archived.path, { ...archived });
      }),
    remove: (file) => Effect.sync(() => void world.archives.delete(file)),
  });

// Apps without a bundle id are left out, as the real Apps does.
const sightings = (world: World) =>
  [...world.apps.entries()].flatMap(([path, app]) => {
    const bundleId = bundleIdOf(path, app);
    if (bundleId === null) return [];
    return [
      {
        path: AbsolutePath.make(path),
        bundleId,
        lastUsed: app.lastUsed === null ? null : EpochSeconds.make(app.lastUsed),
        modified: EpochSeconds.make(app.modified),
      },
    ];
  });

const appsLayer = (world: World) =>
  Layer.succeed(Apps, {
    installed: Effect.sync(() => {
      world.listed.push("apps");
      return sightings(world);
    }),
    unused: (before, keep) =>
      Effect.sync(() => {
        world.listed.push("apps");
        return sightings(world).filter(
          (app) => !keep.includes(app.bundleId) && (app.lastUsed === null || app.lastUsed < before),
        );
      }),
    bundleId: (path) => Effect.sync(() => bundleIdOf(path, world.apps.get(path))),
    needsPassword: (path) => Effect.sync(() => world.appsNeedingPassword.has(path)),
    isRunning: (path) => Effect.sync(() => world.running.has(path)),
    trash: (path) =>
      Effect.sync(() => {
        world.apps.delete(path);
        world.trash.push(path);
      }),
    lastUsed: (path) =>
      Effect.sync(() => {
        const used = world.apps.get(path)?.lastUsed ?? null;
        return used === null ? null : EpochSeconds.make(used);
      }),
    icon: (path) =>
      Effect.sync(() => {
        world.iconsRead.push(path);
        return `icon of ${path}`;
      }),
  });

const messengerLayer = (world: World) =>
  Layer.succeed(Messenger, {
    notify: () => Effect.void,
    createSession: (title, directory) =>
      Effect.sync(() => {
        const id = SessionId.make(`ses_${world.sessions.length + 1}`);
        world.sessions.push({ id, title, directory });
        return id;
      }),
    rename: (session, title) =>
      Effect.sync(() => {
        const found = world.sessions.find((entry) => entry.id === session);
        if (found !== undefined) found.title = title;
      }),
    toSession: (session, description, text, ask = false) =>
      Effect.sync(() => void world.told.push({ session, description, text, ask })),
  });

// Read config.json as it is now, as each command of the real program does.
const settingsLayer = (world: World) =>
  Layer.succeed(Settings, {
    get config() {
      return resolveConfig(world.file, HOME);
    },
    get file() {
      return world.file;
    },
    path: AbsolutePath.make(`${HOME}/.config/mac-cleanup/config.json`),
  });

// The owner's own home; the store and the lock are in memory; what runs is the world's.
const placeOf = (world: World) =>
  Place.fixed({
    home: HOME,
    confined: false,
    trash: null,
    state: AbsolutePath.make(`${HOME}/.local/state/mac-cleanup`),
    database: ":memory:",
    lockFile: "memory",
    icons: `${HOME}/.local/state/mac-cleanup/icons`,
    logs: `${HOME}/.local/state/mac-cleanup/logs`,
    readOnly: false,
    get running() {
      return world.runningParts;
    },
  });

export const worldLayer = (world: World) => {
  // One store: the engine's repositories env and the commands share it.
  const store = Store.layer(":memory:");
  const system = Layer.mergeAll(
    settingsLayer(world),
    gitLayer(world),
    branchesLayer(world),
    diskLayer(world),
    archiverLayer(world),
    strategyLayers(world),
    store,
    placeOf(world),
  );
  return Layer.mergeAll(
    placeOf(world),
    settingsLayer(world),
    gitLayer(world),
    branchesLayer(world),
    diskLayer(world),
    archiverLayer(world),
    messengerLayer(world),
    Layer.succeed(Progress, {
      emit: (event) => Effect.sync(() => void world.progress.push(event)),
    }),
    appsLayer(world),
    strategyLayers(world),
    engineLayers(world.engine).pipe(Layer.provide(system)),
    lockLayer(world),
    Layer.succeed(AppControl, {
      quit: (bundleId) =>
        Effect.sync(() => {
          world.controlled.push(`quit ${bundleId}`);
          return world.quitting(bundleId);
        }),
      bundlePath: (bundleId) => Effect.sync(() => world.bundlePathOf(bundleId)),
      command: (bundleId) =>
        Effect.sync(() => {
          world.controlled.push(`command ${bundleId}`);
          return world.quitting(bundleId);
        }),
      shutdownSimulators: Effect.sync(() => void world.controlled.push("shutdown simulators")),
    }),
    // The machine the world is now: a test may move to another.
    Layer.succeed(Machine, { identity: Effect.sync(() => world.machine) }),
    store,
    TestClock.layer(),
  );
};

// The lock in memory, telling the world each time it is taken.
const lockLayer = (world: World) =>
  Layer.effect(
    Lock,
    Effect.map(Effect.service(Lock), (lock) => ({
      ...lock,
      acquire: Effect.tap(lock.acquire, () =>
        Effect.sync(() => {
          world.locksTaken += 1;
          world.onLock(world.locksTaken);
        }),
      ),
    })),
  ).pipe(Layer.provide(Lock.memory));

// The machine every test world runs on.
export const MACHINE = { id: MachineId.make("mac:TEST-MACHINE"), label: "test-mac" };

// One world and its runtime: the store lives as long as the runtime.
export const makeWorld = async () => {
  const world = new World();
  const runtime = ManagedRuntime.make(worldLayer(world));
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof worldLayer>>>) =>
    runtime.runPromise(effect);
  await run(TestClock.setTime(START * 1000));
  const at = (seconds: number) => {
    world.now = seconds;
    return run(TestClock.setTime(seconds * 1000));
  };
  // What `cleanup config --set` does: the new config.json, recorded in the store.
  const setConfig = (change: ConfigEdit) => {
    world.file = edited(world.file, change);
    return run(
      Effect.gen(function* () {
        return yield* (yield* Store).syncConfigRevision(world.file, yield* nowSeconds);
      }),
    );
  };
  return { world, run, at, setConfig, dispose: () => runtime.dispose() };
};
