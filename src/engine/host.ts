// Sizing is the Walker's, never the driver's. The live machine reads folders through the run's
// Places (system/Places.ts): nothing it reads fails or hangs, what could not be read is noted with
// its path, and a folder of a medium no driver works on is not read at all.
// Laws: tests/host-errors.test.ts (F2: every error names its path)
import { rm } from "node:fs/promises";
import { basename } from "node:path";
import { Context, Effect, Layer } from "effect";
import { isAtOrUnder } from "../domain/paths.ts";
import { AbsolutePath, EpochSeconds } from "../domain/primitives.ts";
import { CommandFailed } from "../errors.ts";
import { env, exec, execOutput } from "../system/exec.ts";
import { type FolderTrash, moveToFolder } from "../system/folderTrash.ts";
import type { PlaceApi } from "../system/Place.ts";
import {
  type FileStat,
  localPlaces,
  localTable,
  Places,
  type PlacesApi,
  walkingPlaces,
} from "../system/Places.ts";
import type { MountTable } from "../domain/medium.ts";
import type { Scan } from "../domain/scan.ts";
import { parseDu } from "../system/sizeTree.ts";
import { intoOf, type TrashOutcome, trashEach } from "./trash.ts";
import type { Platform } from "./ids.ts";
import { newestChange, newestChangeOrMove } from "./newest.ts";

export type Argv = readonly [string, ...Array<string>];

export interface HostApi {
  readonly platform: Platform;
  readonly home: AbsolutePath;
  readonly env: (name: string) => string | undefined;
  // What the tool printed on stdout; fails when it exits non-zero.
  readonly run: (argv: Argv, cwd?: AbsolutePath) => Effect.Effect<string, CommandFailed>;
  readonly onPath: (tool: string) => Effect.Effect<boolean>;
  // Names directly inside `dir`; none when it cannot be read.
  readonly list: (dir: AbsolutePath) => Effect.Effect<ReadonlyArray<string>>;
  readonly exists: (path: AbsolutePath) => Effect.Effect<boolean>;
  // The newest change at or below the path, looking a bounded way down; null
  // when it could not tell (gone, unreadable, too much to look at).
  readonly newestChange: (path: AbsolutePath) => Effect.Effect<EpochSeconds | null>;
  // Law C1: whether the path or anything at or below it (looked at as newestChange does) changed
  // after `since`, its content (mtime) or its status (ctime: moved in, renamed, permissions); null
  // when it could not tell. The one seam for "changed since" when a driver decides age.
  readonly changedSince: (path: AbsolutePath, since: EpochSeconds) => Effect.Effect<boolean | null>;
  // The device the path is on (st_dev); null when it cannot be read.
  readonly device: (path: AbsolutePath) => Effect.Effect<number | null>;
  // A small text file's contents (at most READ_LIMIT bytes); null when it
  // cannot be read.
  readonly readText: (path: AbsolutePath) => Effect.Effect<string | null>;
  // Where the path leads through symlinks; null when it cannot be resolved.
  readonly realPath: (path: AbsolutePath) => Effect.Effect<AbsolutePath | null>;
  // lstat: what it is, how big, when it changed; null when it is not there or
  // cannot be read.
  readonly stat: (path: AbsolutePath) => Effect.Effect<PathStat | null>;
  // Moves the paths to the Trash: each one moved, already gone, or kept with
  // why (trash.ts); fails only when the Trash could not be asked at all.
  readonly trash: (paths: ReadonlyArray<AbsolutePath>) => Effect.Effect<TrashOutcome>;
  // Deletes the paths outright (what comes back by itself: engine/disposal.ts), each removed (as
  // `moved`, with no `into`), already gone, or kept with why.
  readonly remove: (paths: ReadonlyArray<AbsolutePath>) => Effect.Effect<TrashOutcome>;
  // The allocated bytes at or below the paths (du -k -x -s: blocks on this
  // disk, never materializing a cloud file); a path not there holds none;
  // null when it could not tell. What a step frees is measured with it.
  readonly allocated: (paths: ReadonlyArray<AbsolutePath>) => Effect.Effect<number | null>;
}

export interface PathStat {
  readonly kind: "file" | "directory" | "symlink" | "other";
  readonly bytes: number;
  readonly modified: EpochSeconds;
  // Last read (atime): moved by anything that reads it, a preview too.
  readonly accessed: EpochSeconds;
  readonly device: number;
  readonly inode: number;
}

const READ_LIMIT = 1024 * 1024;

// How far newestChange and changedSince look down.
const NEWEST_BUDGET = { entries: 2_000, depth: 2, timeMs: 2_000 };

const existsAt = (places: PlacesApi) => (path: AbsolutePath) =>
  Effect.promise(() => places.stat(path).then((found) => found !== null));

// du takes a while on a big tree; past this it cannot tell.
const DU_LIMITS = { timeoutMs: 5 * 60_000, maxOutputBytes: 1024 * 1024 };

// `du -k -x -s` prints "<kilobytes>\t<path>" per path. A file inside that
// cannot be read counts as nothing, before and after alike.
const allocatedLive = (places: PlacesApi) => (paths: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const there = yield* Effect.forEach(paths, existsAt(places));
    // A path inside another given one is counted with it, once.
    const present = paths.filter(
      (path, index) =>
        there[index] === true &&
        !paths.some((other) => other !== path && path.startsWith(`${other}/`)),
    );
    if (present.length === 0) return 0;
    const said = yield* execOutput("/usr/bin/du", ["-k", "-x", "-s", "--", ...present], DU_LIMITS);
    return [...parseDu(said.stdout).values()].reduce((sum, bytes) => sum + bytes, 0);
  }).pipe(Effect.orElseSucceed(() => null));

const pathStatOf = (stats: FileStat): PathStat => ({
  kind: stats.kind,
  bytes: stats.size,
  modified: EpochSeconds.make(Math.floor(stats.mtimeMs / 1000)),
  accessed: EpochSeconds.make(Math.floor(stats.atimeMs / 1000)),
  device: stats.dev,
  inode: stats.ino,
});

const statOf = (places: PlacesApi) => (path: AbsolutePath) =>
  Effect.promise(() =>
    places.stat(path).then((stats) => (stats === null ? null : pathStatOf(stats))),
  );

const readTextOf = (places: PlacesApi) => (path: AbsolutePath) =>
  Effect.promise(async () => {
    const stats = await places.stat(path);
    if (stats === null || stats.kind !== "file" || stats.size > READ_LIMIT) return null;
    return places.readText(path);
  });

const realPathOf = (places: PlacesApi) => (path: AbsolutePath) =>
  Effect.promise(() =>
    places.realPath(path).then((real) => (real === null ? null : AbsolutePath.make(real))),
  );

export interface FixedHost {
  readonly platform?: Platform;
  readonly home: AbsolutePath;
  readonly env?: Readonly<Record<string, string>>;
  // Answers by the argv joined with spaces; a missing answer fails.
  readonly answers?: Readonly<Record<string, string>>;
  readonly folders?: Readonly<Record<string, ReadonlyArray<string>>>;
  // The newest change at or below each path, in epoch seconds.
  readonly changed?: Readonly<Record<string, number>>;
  // The newest status change (ctime: a move in, a rename) at or below each path; with `changed`
  // and the path's stat, what changedSince reads.
  readonly moved?: Readonly<Record<string, number>>;
  readonly devices?: Readonly<Record<string, number>>;
  readonly texts?: Readonly<Record<string, string>>;
  // Symlinks: where each leads.
  readonly links?: Readonly<Record<string, string>>;
  readonly stats?: Readonly<Record<string, PathStat>>;
  readonly trashed?: Array<AbsolutePath>;
  // What it deleted outright.
  readonly removed?: Array<AbsolutePath>;
  // Paths the Trash finds gone, and those it refuses (with why).
  readonly gone?: ReadonlyArray<string>;
  readonly refused?: Readonly<Record<string, string>>;
  // The allocated bytes of each path (none: allocated cannot tell); what
  // the Trash takes leaves it, and everything below it.
  readonly allocated?: Map<string, number>;
  // Its mount table (system/Places.ts); one local disk holding everything without it.
  readonly table?: MountTable;
  // What each driver scans (domain/driverMedia.ts); every driver everywhere without it.
  readonly scans?: ReadonlyArray<Scan>;
}

const failed = (argv: Argv) =>
  new CommandFailed({ command: argv.join(" "), message: "no answer in the test double" });

// The machine of a test: answers only what `given` says.
export const fixedHost = (given: FixedHost): HostApi => ({
  platform: given.platform ?? "darwin",
  home: given.home,
  env: (name) => given.env?.[name],
  run: (argv) => {
    const said = given.answers?.[argv.join(" ")];
    return said === undefined ? Effect.fail(failed(argv)) : Effect.succeed(said);
  },
  onPath: (tool) =>
    Effect.succeed(Object.keys(given.answers ?? {}).some((key) => key.startsWith(`${tool} `))),
  list: (dir) => Effect.succeed(given.folders?.[dir] ?? []),
  exists: (path) =>
    Effect.succeed(
      Object.entries(given.folders ?? {}).some(
        ([dir, names]) => dir === path || names.some((name) => `${dir}/${name}` === path),
      ),
    ),
  newestChange: (path) => {
    const at = given.changed?.[path];
    return Effect.succeed(at === undefined ? null : EpochSeconds.make(at));
  },
  changedSince: (path, since) => Effect.succeed(fixedChangedSince(given, path, since)),
  device: (path) => Effect.succeed(given.devices?.[path] ?? null),
  readText: (path) => Effect.succeed(given.texts?.[path] ?? null),
  realPath: (path) => {
    const link = given.links?.[path];
    return Effect.succeed(link === undefined ? path : AbsolutePath.make(link));
  },
  stat: (path) => Effect.succeed(given.stats?.[path] ?? null),
  trash: (paths) => Effect.sync(() => fixedTrash(given, paths, given.trashed)),
  remove: (paths) => Effect.sync(() => ({ ...fixedTrash(given, paths, given.removed), into: [] })),
  allocated: (paths) =>
    Effect.sync(() => {
      const sizes = given.allocated;
      if (sizes === undefined) return null;
      return [...sizes]
        .filter(([path]) => paths.some((one) => isAtOrUnder(path, one)))
        .reduce((sum, [, bytes]) => sum + bytes, 0);
    }),
});

// Desktop and Documents, when the test's iCloud Drive links to them: File Provider keeps them.
const icloudKept = (given: FixedHost) => {
  const drive = `${given.home}/Library/Mobile Documents/com~apple~CloudDocs`;
  return ["Desktop", "Documents"].flatMap((name) =>
    given.links?.[`${drive}/${name}`] === `${given.home}/${name}`
      ? [AbsolutePath.make(`${given.home}/${name}`)]
      : [],
  );
};

// What a test's machine knows of the path's changes: none known, it cannot tell.
const fixedChangedSince = (given: FixedHost, path: AbsolutePath, since: EpochSeconds) => {
  const known = [given.changed?.[path], given.moved?.[path], given.stats?.[path]?.modified];
  const times = known.filter((time) => time !== undefined);
  return times.length === 0 ? null : Math.max(...times) > since;
};

const fixedTrash = (
  given: FixedHost,
  paths: ReadonlyArray<AbsolutePath>,
  into: Array<AbsolutePath> | undefined,
): TrashOutcome => {
  const gone = paths.filter((path) => given.gone?.includes(path) === true);
  const kept = paths.flatMap((path) => {
    const reason = given.refused?.[path];
    return reason === undefined ? [] : [{ path, reason }];
  });
  const moved = paths.filter(
    (path) => !gone.includes(path) && !kept.some((one) => one.path === path),
  );
  into?.push(...moved);
  for (const key of given.allocated?.keys() ?? []) {
    if (moved.some((path) => isAtOrUnder(key, path))) given.allocated?.delete(key);
  }
  const trash = AbsolutePath.make(`${given.home}/.Trash`);
  return {
    moved,
    gone,
    kept,
    into: moved.map((path) => ({ path, trashed: AbsolutePath.make(`${trash}/${basename(path)}`) })),
  };
};

// Deletes each path outright, or fails at the first it cannot (naming it); a confined program only
// inside its home.
const deleteEach =
  (home: AbsolutePath, folder: FolderTrash | null) => (paths: ReadonlyArray<AbsolutePath>) =>
    Effect.tryPromise({
      try: async () => {
        for (const path of paths) {
          if (folder !== null && !isAtOrUnder(path, home)) {
            throw new Error(`${path} is outside the confined home ${home}`);
          }
          await rm(path, { recursive: true, force: false }).catch((cause: unknown) => {
            const message = cause instanceof Error ? cause.message : String(cause);
            throw new Error(message.includes(path) ? message : `${path}: ${message}`);
          });
        }
        return [];
      },
      catch: (cause) =>
        new CommandFailed({
          command: `rm -r ${paths.join(" ")}`,
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    });

// The machine as it is, for the given home; a confined program's Trash is a
// folder under its home (system/folderTrash.ts), the system's otherwise.
const liveHost = (home: AbsolutePath, folder: FolderTrash | null, places: PlacesApi): HostApi => ({
  platform: process.platform as Platform,
  home,
  // As the tools see it (system/exec.ts): a confined program's has none of
  // the owner's tool settings.
  env: (name) => env[name],
  run: ([command, ...args], cwd) => exec(command, args, undefined, cwd),
  onPath: (tool) =>
    exec("which", [tool]).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    ),
  list: (dir) =>
    Effect.promise(() =>
      places.list(dir).then((entries) => (entries ?? []).map((entry) => entry.name)),
    ),
  exists: existsAt(places),
  // Looking down goes only where the calling driver scans (law M5).
  newestChange: (path) =>
    Effect.flatMap(walkingPlaces(places), (mine) => newestChange(mine, path, NEWEST_BUDGET)),
  changedSince: (path, since) =>
    Effect.flatMap(walkingPlaces(places), (mine) =>
      newestChangeOrMove(mine, path, NEWEST_BUDGET),
    ).pipe(Effect.map((newest) => (newest === null ? null : newest > since))),
  device: (path) =>
    Effect.promise(() => places.stat(path).then((stats) => (stats === null ? null : stats.dev))),
  readText: readTextOf(places),
  realPath: realPathOf(places),
  stat: statOf(places),
  trash: trashEach({
    move:
      folder === null
        ? (paths) => exec("/usr/bin/trash", ["-v", ...paths]).pipe(Effect.map(intoOf))
        : moveToFolder(folder),
    exists: existsAt(places),
  }),
  remove: trashEach({ move: deleteEach(home, folder), exists: existsAt(places) }),
  allocated: allocatedLive(places),
});

// The live machine over these places (tests/host-errors.test.ts).
export const hostOver = liveHost;

export class Host extends Context.Service<Host, HostApi>()("mac-cleanup/engine/Host") {
  // The machine as it is, for the Places' home, its Trash the system's.
  static readonly live = Layer.effect(
    Host,
    Effect.map(Effect.service(Places), (places) => liveHost(places.home, null, places)),
  );

  // The machine where the program works (system/Place.ts), read through this run's Places.
  static readonly placed = (place: PlaceApi) =>
    Layer.effect(
      Host,
      Effect.map(Effect.service(Places), (places) =>
        liveHost(
          place.home,
          place.trash === null ? null : { home: place.home, folder: place.trash },
          places,
        ),
      ),
    );

  // A machine that answers only what the test says, and records what it trashed, with its places.
  static readonly fixed = (given: FixedHost) =>
    Layer.succeedContext(
      Context.make(Host, fixedHost(given)).pipe(
        Context.add(
          Places,
          localPlaces(
            given.home,
            given.table ?? localTable(given.home, icloudKept(given)),
            given.scans,
          ),
        ),
      ),
    );
}
