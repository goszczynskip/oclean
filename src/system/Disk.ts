// Every folder is read through the run's Places: a walk never goes into a medium no driver works
// on, and a folder that cannot be read (or does not answer) is noted and left out, never failing
// the walk.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";
import { CommandFailed } from "../errors.ts";
import { AbsolutePath, Bytes, EpochSeconds, type Sha256Hex } from "../domain/primitives.ts";
import { exec } from "./exec.ts";
import { fingerprint } from "./fingerprint.ts";
import { intoOf, isAtOrBelow, moveToFolder } from "./folderTrash.ts";
import type { TrashedPath } from "../domain/outcome.ts";
import type { PlaceApi } from "./Place.ts";
import { Places, type PlacesApi, walkingPlaces } from "./Places.ts";
import { sizeTree, type TreeSize } from "./sizeTree.ts";

// A file as the disk holds it: the blocks it takes, not its length.
interface FoundFile {
  readonly path: AbsolutePath;
  readonly bytes: Bytes;
  readonly modifiedAt: EpochSeconds;
}

export interface FoundRepo {
  readonly path: AbsolutePath;
  // A linked worktree has a .git file instead of a .git directory.
  readonly linked: boolean;
}

type Fx<A> = Effect.Effect<A, CommandFailed>;

export interface DiskApi {
  readonly findRepos: (
    roots: ReadonlyArray<AbsolutePath>,
    skip: ReadonlySet<string>,
  ) => Effect.Effect<ReadonlyArray<FoundRepo>>;
  // The directories directly inside `path`, hidden ones included.
  readonly subdirectories: (path: AbsolutePath) => Effect.Effect<ReadonlyArray<AbsolutePath>>;
  // The files directly inside `path`, by path; none when it cannot be read.
  readonly files: (path: AbsolutePath) => Effect.Effect<ReadonlyArray<FoundFile>>;
  readonly size: (path: AbsolutePath) => Effect.Effect<Bytes>;
  // A folder's size and the sizes of folders inside it, read in one pass.
  readonly sizeTree: (
    root: AbsolutePath,
    inner: ReadonlyArray<AbsolutePath>,
  ) => Effect.Effect<TreeSize>;
  // What changes when a folder's contents change, mostly: its entries and
  // theirs, with their times and sizes. Null when the folder is not there.
  readonly fingerprint: (path: AbsolutePath) => Effect.Effect<Sha256Hex | null>;
  readonly exists: (path: AbsolutePath) => Effect.Effect<boolean>;
  readonly removeTree: (path: AbsolutePath) => Fx<void>;
  // Moves the path to the Trash; where it went.
  readonly trash: (path: AbsolutePath) => Fx<ReadonlyArray<TrashedPath>>;
}

const MAX_DEPTH = 5;

const gitEntry = (places: PlacesApi, dir: string) =>
  places.stat(join(dir, ".git")).then((info) => {
    if (info === null) return "none" as const;
    return info.kind === "directory" ? "dir" : "file";
  });

// The folders directly inside `dir` a walk may go into.
const subdirectories = async (places: PlacesApi, dir: string, skip: ReadonlySet<string>) => {
  const entries = (await places.list(dir)) ?? [];
  return entries
    .filter((entry) => entry.folder && !skip.has(entry.name))
    .map((entry) => join(dir, entry.name))
    .filter((path) => places.enters(path));
};

const walk = async (places: PlacesApi, root: AbsolutePath, skip: ReadonlySet<string>) => {
  const repos: Array<FoundRepo> = [];
  if (!places.enters(root)) return repos;
  const stack: Array<readonly [string, number]> = [[root, 0]];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [dir, depth] = next;
    const git = await gitEntry(places, dir);
    if (git !== "none") repos.push({ path: AbsolutePath.make(dir), linked: git === "file" });
    if (depth < MAX_DEPTH) {
      for (const child of await subdirectories(places, dir, skip)) stack.push([child, depth + 1]);
    }
  }
  return repos;
};

const findRepos =
  (places: PlacesApi) => (roots: ReadonlyArray<AbsolutePath>, skip: ReadonlySet<string>) =>
    Effect.promise(async () => {
      const found = new Map<string, FoundRepo>();
      for (const root of roots) {
        for (const repo of await walk(places, root, skip)) found.set(repo.path, repo);
      }
      return [...found.values()].toSorted((a, b) => a.path.localeCompare(b.path));
    });

// A stat block is 512 bytes, whatever the file system's block size.
const STAT_BLOCK = 512;

const files = (places: PlacesApi) => (dir: AbsolutePath) =>
  Effect.promise(async () => {
    const entries = (await places.list(dir)) ?? [];
    const found = await Promise.all(
      entries
        .filter((entry) => !entry.folder)
        .map(async (entry) => {
          const path = join(dir, entry.name);
          const info = await places.stat(path);
          if (info === null || info.kind !== "file") return [];
          return [
            {
              path: AbsolutePath.make(path),
              bytes: Bytes.make(info.blocks * STAT_BLOCK),
              modifiedAt: EpochSeconds.make(Math.floor(info.mtimeMs / 1000)),
            },
          ];
        }),
    );
    return found.flat().toSorted((a, b) => a.path.localeCompare(b.path));
  });

// What `du` reports; zero when it cannot tell.
const size = (path: AbsolutePath) => sizeTree(path, []).pipe(Effect.map((tree) => tree.gross));

// The search for repositories and a folder's subfolders go only where the calling driver scans
// (law M5; the repositories' driver's, when it is the one calling).
const liveDisk = (places: PlacesApi): DiskApi => ({
  findRepos: (roots, skip) =>
    Effect.flatMap(walkingPlaces(places), (mine) => findRepos(mine)(roots, skip)),
  subdirectories: (path) =>
    Effect.flatMap(walkingPlaces(places), (mine) =>
      Effect.promise(() => subdirectories(mine, path, new Set())),
    ).pipe(Effect.map((dirs) => dirs.map((dir) => AbsolutePath.make(dir)).toSorted())),
  files: files(places),
  size,
  sizeTree,
  fingerprint: (path) => fingerprint(places, path),
  exists: (path) => Effect.promise(() => places.stat(path).then((found) => found !== null)),
  removeTree: (path) =>
    Effect.tryPromise({
      try: () => rm(path, { recursive: true, force: true }),
      catch: (cause) => new CommandFailed({ command: `rm -r ${path}`, message: String(cause) }),
    }),
  trash: (path) => exec("/usr/bin/trash", ["-v", path]).pipe(Effect.map(intoOf)),
});

// The disk where the program works: a confined program's Trash is a folder under its home
// (Place.ts).
const placedDisk = (place: PlaceApi, places: PlacesApi): DiskApi => {
  const live = liveDisk(places);
  const folder = place.trash;
  if (folder === null) return live;
  const move = moveToFolder({ home: place.home, folder });
  const removeTree = (path: AbsolutePath) =>
    isAtOrBelow(path, place.home)
      ? live.removeTree(path)
      : Effect.fail(
          new CommandFailed({ command: `rm -r ${path}`, message: "outside the confined home" }),
        );
  return { ...live, removeTree, trash: (path) => move([path]) };
};

export class Disk extends Context.Service<Disk, DiskApi>()("mac-cleanup/Disk") {
  static readonly Live = Layer.effect(Disk, Effect.map(Effect.service(Places), liveDisk));

  static readonly placed = (place: PlaceApi) =>
    Layer.effect(
      Disk,
      Effect.map(Effect.service(Places), (places) => placedDisk(place, places)),
    );
}
