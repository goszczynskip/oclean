import { lstat, opendir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";
import { CommandFailed } from "../errors.ts";
import { AbsolutePath, Bytes, EpochSeconds, type Sha256Hex } from "../domain/primitives.ts";
import { exec } from "./exec.ts";
import { fingerprint } from "./fingerprint.ts";
import { intoOf, isAtOrBelow, moveToFolder } from "./folderTrash.ts";
import type { TrashedPath } from "../domain/outcome.ts";
import type { PlaceApi } from "./Place.ts";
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

const gitEntry = (dir: string) =>
  lstat(join(dir, ".git")).then(
    (info) => (info.isDirectory() ? "dir" : "file"),
    () => "none" as const,
  );

const subdirectories = async (dir: string, skip: ReadonlySet<string>) => {
  const found: Array<string> = [];
  const handle = await opendir(dir).catch(() => null);
  if (handle === null) return found;
  for await (const entry of handle) {
    if (entry.isDirectory() && !skip.has(entry.name)) found.push(join(dir, entry.name));
  }
  return found;
};

const walk = async (root: AbsolutePath, skip: ReadonlySet<string>) => {
  const repos: Array<FoundRepo> = [];
  const stack: Array<readonly [string, number]> = [[root, 0]];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [dir, depth] = next;
    const git = await gitEntry(dir);
    if (git !== "none") repos.push({ path: AbsolutePath.make(dir), linked: git === "file" });
    if (depth < MAX_DEPTH) {
      for (const child of await subdirectories(dir, skip)) stack.push([child, depth + 1]);
    }
  }
  return repos;
};

const findRepos = (roots: ReadonlyArray<AbsolutePath>, skip: ReadonlySet<string>) =>
  Effect.promise(async () => {
    const found = new Map<string, FoundRepo>();
    for (const root of roots) {
      for (const repo of await walk(root, skip)) found.set(repo.path, repo);
    }
    return [...found.values()].toSorted((a, b) => a.path.localeCompare(b.path));
  });

// A stat block is 512 bytes, whatever the file system's block size.
const STAT_BLOCK = 512;

const files = (dir: AbsolutePath) =>
  Effect.promise(async () => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const found = await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const path = join(dir, entry.name);
          const info = await lstat(path).catch(() => null);
          if (info === null) return [];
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

const liveDisk: DiskApi = {
  findRepos,
  subdirectories: (path) =>
    Effect.promise(() => subdirectories(path, new Set())).pipe(
      Effect.map((dirs) => dirs.map((dir) => AbsolutePath.make(dir)).toSorted()),
    ),
  files,
  size,
  sizeTree,
  fingerprint,
  exists: (path) =>
    Effect.promise(() =>
      lstat(path).then(
        () => true,
        () => false,
      ),
    ),
  removeTree: (path) =>
    Effect.tryPromise({
      try: () => rm(path, { recursive: true, force: true }),
      catch: (cause) => new CommandFailed({ command: `rm -r ${path}`, message: String(cause) }),
    }),
  trash: (path) => exec("/usr/bin/trash", ["-v", path]).pipe(Effect.map(intoOf)),
};

export class Disk extends Context.Service<Disk, DiskApi>()("mac-cleanup/Disk") {
  static readonly Live = Layer.succeed(Disk, liveDisk);

  // The disk where the program works: a confined program's Trash is a folder
  // under its home (Place.ts).
  static readonly placed = (place: PlaceApi) => {
    const folder = place.trash;
    if (folder === null) return Disk.Live;
    const move = moveToFolder({ home: place.home, folder });
    const removeTree = (path: AbsolutePath) =>
      isAtOrBelow(path, place.home)
        ? liveDisk.removeTree(path)
        : Effect.fail(
            new CommandFailed({ command: `rm -r ${path}`, message: "outside the confined home" }),
          );
    return Layer.succeed(Disk, { ...liveDisk, removeTree, trash: (path) => move([path]) });
  };
}
