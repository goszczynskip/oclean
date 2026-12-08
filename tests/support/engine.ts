// The engine in the world in memory: which drivers are registered (none by
// default; the world registers the repositories' drivers), the
// machine they see (Host.fixed's answers, the walker's sizes, the app
// inventory, the guard probes' answers), each read when asked, so a test may
// change them between commands. The survey is made afresh each time.
import { Clock, Effect, Layer } from "effect";
import { CloudEvictor } from "../../src/engine/evictor.ts";
import { AbsolutePath, EpochSeconds } from "../../src/domain/primitives.ts";
import type { Driver } from "../../src/engine/driver.ts";
import {
  AppInventory,
  type ContainerMetadata,
  type AppPolicy,
  defaultPolicy,
  type Inventory,
  type MetadataRead,
} from "../../src/engine/drivers/appFootprint/inventory.ts";
import { ReposEnv, type ReposEnvApi } from "../../src/engine/drivers/repos/env.ts";
import { currentOwnership, survey } from "../../src/engine/engine.ts";
import { GuardProbes, type GuardProbesApi } from "../../src/engine/guardEval.ts";
import { type FixedHost, fixedHost, Host, type HostApi } from "../../src/engine/host.ts";
import { Drivers } from "../../src/engine/registry.ts";
import { pathRules } from "../../src/engine/rules/pathRules.ts";
import { fixedWalker, type Sized, Walker } from "../../src/engine/walker.ts";
import { Surveyed } from "../../src/plan/surveyed.ts";
import { Place } from "../../src/system/Place.ts";
import { localPlaces, Places } from "../../src/system/Places.ts";
import { Settings } from "../../src/system/Settings.ts";
import type { RunScope } from "../../src/domain/records.ts";
import { HOME } from "./constants.ts";

export interface FakeEngine {
  drivers: ReadonlyArray<Driver>;
  host: FixedHost;
  sizes: Map<AbsolutePath, Sized>;
  // What the rest of the world in memory says of a path the test sized or
  // listed nowhere else (its repositories, folders and files).
  world?: {
    readonly sizeOf: (path: AbsolutePath) => Sized | undefined;
    readonly list: (dir: AbsolutePath) => ReadonlyArray<string>;
  };
  inventory: Inventory;
  readonly metadata: Map<AbsolutePath, ContainerMetadata>;
  probes: GuardProbesApi;
  policy: AppPolicy;
}

// Guards that all pass: nothing running, nothing open, nothing installed.
export const passingProbes: GuardProbesApi = {
  processes: Effect.succeed([]),
  identity: () => Effect.succeed({ device: 1, inode: 2 }),
  newestChange: () => Effect.succeed(EpochSeconds.make(0)),
  realPath: (path) => Effect.succeed(path),
  openFiles: () => Effect.succeed([]),
  bundleIdAt: () => Effect.succeed(null),
  installed: () => Effect.succeed([]),
  onPath: () => Effect.succeed(true),
  unsynced: () => Effect.succeed([]),
  bootedSimulators: Effect.succeed(0),
  // Where everything is in a test: the one local disk of Places.local.
  medium: (path) => Effect.succeed(localPlaces(HOME).mediumOf(path)),
};

// The guard probes as a layer: passing, but for what the test overrides.
export const probes = (overrides: Partial<GuardProbesApi> = {}) =>
  Layer.succeed(GuardProbes, { ...passingProbes, ...overrides });

export const fakeEngine = (home: AbsolutePath): FakeEngine => ({
  drivers: [],
  host: { home },
  sizes: new Map(),
  inventory: { bundles: [], complete: true },
  metadata: new Map(),
  probes: passingProbes,
  policy: defaultPolicy,
});

// For machines whose registry has no repos or archives driver: the env is
// part of every driver's environment, and nothing here may read it.
export const noReposEnv = Layer.succeed(
  ReposEnv,
  new Proxy({} as ReposEnvApi, {
    get: (_target, name) => {
      throw new Error(`the repositories' env was read (${String(name)}) in a test without it`);
    },
  }),
);

// For machines that evict nothing: the cloud driver reports instead.
export const noEvictor = CloudEvictor.unavailable("no evictor in this test");

const hostOf = (engine: FakeEngine): HostApi => {
  const now = () => fixedHost(engine.host);
  return {
    get platform() {
      return now().platform;
    },
    home: engine.host.home,
    env: (name) => now().env(name),
    run: (argv, cwd) => now().run(argv, cwd),
    onPath: (tool) => now().onPath(tool),
    list: (dir) =>
      now()
        .list(dir)
        .pipe(
          Effect.map((names) => (names.length > 0 ? names : (engine.world?.list(dir) ?? names))),
        ),
    exists: (path) => now().exists(path),
    newestChange: (path) => now().newestChange(path),
    changedSince: (path, since) => now().changedSince(path, since),
    device: (path) => now().device(path),
    readText: (path) => now().readText(path),
    realPath: (path) => now().realPath(path),
    stat: (path) => now().stat(path),
    trash: (paths) => now().trash(paths),
    remove: (paths) => now().remove(paths),
    allocated: (paths) => now().allocated(paths),
  };
};

const probesOf = (engine: FakeEngine): GuardProbesApi => ({
  get processes() {
    return engine.probes.processes;
  },
  identity: (path) => engine.probes.identity(path),
  newestChange: (path) => engine.probes.newestChange(path),
  realPath: (path) => engine.probes.realPath(path),
  openFiles: (paths) => engine.probes.openFiles(paths),
  bundleIdAt: (bundle) => engine.probes.bundleIdAt(bundle),
  installed: (ids) => engine.probes.installed(ids),
  onPath: (tool) => engine.probes.onPath(tool),
  unsynced: (paths) => engine.probes.unsynced(paths),
  get bootedSimulators() {
    return engine.probes.bootedSimulators;
  },
  medium: (path) => engine.probes.medium(path),
});

const machineOf = (engine: FakeEngine) =>
  Layer.mergeAll(
    Layer.succeed(Drivers, {
      get all() {
        return engine.drivers;
      },
    }),
    Layer.succeed(Host, hostOf(engine)),
    Layer.succeed(Walker, {
      size: (paths) =>
        Effect.sync(
          () =>
            new Map(
              paths.map((path): [AbsolutePath, Sized] => [
                path,
                engine.sizes.get(path) ?? engine.world?.sizeOf(path) ?? { _tag: "NotSized" },
              ]),
            ),
        ),
      largest: (root, depth, limit) => fixedWalker(engine.sizes).largest(root, depth, limit),
    }),
    Layer.succeed(AppInventory, {
      inventory: Effect.sync(() => engine.inventory),
      containerMetadata: (container) =>
        Effect.sync((): MetadataRead => {
          const found = engine.metadata.get(container);
          return found === undefined ? { _tag: "Missing" } : { _tag: "Found", metadata: found };
        }),
      details: () => Effect.succeed({ lastUsed: null, needsPassword: false, cask: null }),
      launchAgents: Effect.succeed([]),
      policy: Effect.sync(() => engine.policy),
    }),
    Layer.succeed(GuardProbes, probesOf(engine)),
    ReposEnv.layer,
    noEvictor,
  ).pipe(Layer.provideMerge(Places.local(engine.host.home)));

// A survey made afresh each time it is asked, at the test clock's time.
const surveyedOf = Layer.effect(
  Surveyed,
  Effect.gen(function* () {
    const settings = yield* Settings;
    const place = yield* Place;
    const { home } = place;
    const machine = yield* Effect.context<
      Drivers | Walker | Host | AppInventory | ReposEnv | CloudEvictor | Places
    >();
    const contextAt = (scope: RunScope) =>
      Effect.map(Clock.currentTimeMillis, (millis) => ({
        now: EpochSeconds.make(Math.floor(millis / 1000)),
        home,
        running: place.running,
        rules: pathRules,
        scope,
        config: settings.config,
      }));
    return {
      // Who owns what, discovered afresh each time: a test changes the
      // drivers between commands.
      ownership: (scope: RunScope) =>
        contextAt(scope).pipe(
          Effect.flatMap((context) => currentOwnership(context, settings.config.ownership)),
          Effect.provideContext(machine),
        ),
      survey: (scope: RunScope) =>
        Effect.gen(function* () {
          const now = EpochSeconds.make(Math.floor((yield* Clock.currentTimeMillis) / 1000));
          const { config } = settings;
          const context = { now, home, running: place.running, rules: pathRules, scope, config };
          return yield* survey(context, config.ownership);
        }).pipe(Effect.provideContext(machine)),
    };
  }),
);

export const engineLayers = (engine: FakeEngine) =>
  surveyedOf.pipe(Layer.provideMerge(machineOf(engine)));
