// Needs no config: it is how the first one is made.
import { basename, join } from "node:path";
import { Effect } from "effect";
import { isAtOrUnder } from "../domain/paths.ts";
import { AbsolutePath, EpochSeconds } from "../domain/primitives.ts";
import { nowSeconds } from "../system/clock.ts";
import { SKIP_DIRS } from "../engine/drivers/repos/policy.ts";
import { Disk } from "../system/Disk.ts";
import { Git } from "../system/Git.ts";
import { Places } from "../system/Places.ts";

export interface Folder {
  readonly path: AbsolutePath;
  readonly repos: number;
  readonly idle: number;
}

export interface Candidate extends Folder {
  readonly folders: ReadonlyArray<Folder>;
}

// Folders in the home directory that hold media or system state, not code.
const NOT_CODE = new Set(["Library", "Applications", "Pictures", "Music", "Movies", "Public"]);

interface Seen {
  readonly path: AbsolutePath;
  readonly idle: boolean;
}

const summarize = (path: AbsolutePath, repos: ReadonlyArray<Seen>): Folder => ({
  path,
  repos: repos.length,
  idle: repos.filter((repo) => repo.idle).length,
});

// The folder directly inside `root` that holds `path`, or the root itself.
const folderOf = (root: AbsolutePath, path: AbsolutePath) => {
  const [first] = path.slice(root.length + 1).split("/");
  return first === undefined || first === "" ? root : AbsolutePath.make(join(root, first));
};

const candidate = (root: AbsolutePath, seen: ReadonlyArray<Seen>): Candidate => {
  const inside = seen.filter((repo) => repo.path !== root && isAtOrUnder(repo.path, root));
  const byFolder = Map.groupBy(inside, (repo) => folderOf(root, repo.path));
  const folders = [...byFolder.entries()]
    .map(([path, repos]) => summarize(path, repos))
    .toSorted((a, b) => a.path.localeCompare(b.path));
  return { ...summarize(root, inside), folders };
};

export interface DiscoverInput {
  readonly home: AbsolutePath;
  readonly archiveAge: number;
  // Listed even when they hold no repositories.
  readonly scanRoots: ReadonlyArray<AbsolutePath>;
}

const roots = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const disk = yield* Disk;
    const top = (yield* disk.subdirectories(home)).filter((dir) => {
      const name = basename(dir);
      return !name.startsWith(".") && !NOT_CODE.has(name);
    });
    const worktrees = AbsolutePath.make(join(home, ".local/share/opencode/worktree"));
    return (yield* disk.exists(worktrees)) ? [...top, worktrees] : top;
  });

const idleSince = (cutoff: EpochSeconds) => (path: AbsolutePath) =>
  Git.use((git) => git.facts(path)).pipe(
    Effect.map((facts): Seen => ({ path, idle: facts.lastActivity < cutoff })),
    Effect.orElseSucceed((): Seen => ({ path, idle: false })),
  );

export const discover = (input: DiscoverInput) =>
  Effect.gen(function* () {
    const where = yield* roots(input.home);
    const found = yield* (yield* Disk).findRepos(where, SKIP_DIRS);
    // What was not walked (another medium) or could not be read goes to the diagnostics.
    yield* (yield* Places).skipped;
    const cutoff = (yield* nowSeconds) - input.archiveAge;
    const seen = yield* Effect.forEach(
      found.map((repo) => repo.path),
      idleSince(EpochSeconds.make(cutoff)),
      { concurrency: 8 },
    );
    return where
      .map((root) => candidate(root, seen))
      .filter((root) => root.repos > 0 || input.scanRoots.includes(root.path));
  });
