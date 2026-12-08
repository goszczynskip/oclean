import { lstat, stat } from "node:fs/promises";
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";
import type { CommandFailed } from "../errors.ts";
import { AbsolutePath, CommitSha, EpochSeconds } from "../domain/primitives.ts";
import type { RepoFacts, Safety } from "../domain/step.ts";
import { exec, slow } from "./exec.ts";

export interface Worktree {
  readonly path: AbsolutePath;
  readonly branch: string | null;
  // Git's own word that the worktree's folder is gone.
  readonly prunable: boolean;
}

// Where a path is in git: the root of the worktree that holds it (the main
// one or a linked one) and the main repository of that worktree.
export interface Located {
  readonly root: AbsolutePath;
  readonly main: AbsolutePath;
}

type Fx<A> = Effect.Effect<A, CommandFailed>;

export interface GitApi {
  // Null when the path is in no worktree. Reads only the path's own repository.
  readonly locate: (path: AbsolutePath) => Effect.Effect<Located | null>;
  readonly facts: (repo: AbsolutePath) => Fx<RepoFacts>;
  // Linked worktrees, without the main one.
  readonly worktrees: (repo: AbsolutePath) => Fx<ReadonlyArray<Worktree>>;
  // Ignored directories with one of `names` that contain no tracked file.
  readonly artifactDirs: (
    repo: AbsolutePath,
    names: ReadonlySet<string>,
  ) => Fx<ReadonlyArray<AbsolutePath>>;
  readonly safety: (repo: AbsolutePath) => Fx<Safety>;
  readonly branchOnRemote: (repo: AbsolutePath, branch: string) => Fx<boolean>;
  readonly gc: (repo: AbsolutePath) => Fx<void>;
  readonly pruneWorktrees: (repo: AbsolutePath) => Fx<void>;
  readonly removeWorktree: (
    repo: AbsolutePath,
    worktree: AbsolutePath,
    discardChanges: boolean,
  ) => Fx<void>;
}

const git = (repo: AbsolutePath, ...args: ReadonlyArray<string>) =>
  exec("git", ["-C", repo, ...args]);

const lines = (text: string) => text.split("\n").filter((line) => line !== "");
const entries = (text: string) => text.split("\0").filter((entry) => entry !== "");

const newestMtime = (repo: AbsolutePath, files: ReadonlyArray<string>) =>
  Effect.promise(async () => {
    let newest = 0;
    for (const file of files) {
      const info = await lstat(join(repo, file)).catch(() => null);
      if (info !== null) newest = Math.max(newest, Math.floor(info.mtimeMs / 1000));
    }
    return newest;
  });

// The newest of the last commit and any file git does not ignore. (.git/index
// is not used: git rewrites it on status, gc and other read-like commands.)
const lastActivity = (repo: AbsolutePath) =>
  Effect.gen(function* () {
    const committed = yield* git(repo, "log", "-1", "--format=%ct").pipe(
      Effect.map((out) => Number(out.trim()) || 0),
      Effect.orElseSucceed(() => 0),
    );
    const files = entries(yield* git(repo, "ls-files", "-z", "-co", "--exclude-standard"));
    const touched = yield* newestMtime(repo, files);
    const newest = Math.max(committed, touched);
    if (newest > 0) return EpochSeconds.make(newest);
    const folder = yield* Effect.promise(() => stat(repo));
    return EpochSeconds.make(Math.floor(folder.mtimeMs / 1000));
  });

// The paths `git status --porcelain` lists: uncommitted or untracked.
const changesOf = (repo: AbsolutePath) =>
  git(repo, "status", "--porcelain").pipe(Effect.map((out) => lines(out).length));

const facts = (repo: AbsolutePath) =>
  Effect.all({
    lastActivity: lastActivity(repo),
    head: git(repo, "rev-parse", "--verify", "-q", "HEAD").pipe(
      Effect.map((out) => CommitSha.make(out.trim())),
      Effect.orElseSucceed(() => null),
    ),
    changes: changesOf(repo),
  }).pipe(Effect.map((found) => ({ ...found, dirty: found.changes > 0 })));

const parseWorktree = (block: string): Worktree | undefined => {
  const fields = new Map(
    lines(block).map((line) => {
      const space = line.indexOf(" ");
      return space === -1 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)];
    }),
  );
  const path = fields.get("worktree");
  if (path === undefined) return undefined;
  const ref = fields.get("branch");
  return {
    path: AbsolutePath.make(path),
    branch: ref === undefined ? null : ref.replace(/^refs\/heads\//, ""),
    prunable: fields.has("prunable"),
  };
};

const worktrees = (repo: AbsolutePath) =>
  git(repo, "worktree", "list", "--porcelain").pipe(
    Effect.map((out) =>
      out
        .trim()
        .split("\n\n")
        .slice(1)
        .flatMap((block) => parseWorktree(block) ?? []),
    ),
  );

// `git worktree list` names the main worktree first; its folder is the main
// repository, wherever the linked worktree is. A submodule's working tree
// names its git directory inside its parent's (`.git/modules/<name>`): that
// is the parent's .git, and the submodule is a repository of its own.
const isSubmoduleGitDir = (path: string) => path.includes("/.git/modules/");

const locate = (path: AbsolutePath) =>
  Effect.all({
    root: git(path, "rev-parse", "--show-toplevel"),
    listed: git(path, "worktree", "list", "--porcelain"),
  }).pipe(
    Effect.map(({ root, listed }): Located | null => {
      const main = parseWorktree(listed.trim().split("\n\n")[0] ?? "")?.path;
      const top = root.trim();
      if (main === undefined || top === "") return null;
      const at = AbsolutePath.make(top);
      return { root: at, main: isSubmoduleGitDir(main) ? at : main };
    }),
    Effect.orElseSucceed(() => null),
  );

const artifactDirs = (repo: AbsolutePath, names: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const ignored = entries(
      yield* git(repo, "ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"),
    )
      .map((entry) => entry.replace(/\/$/, ""))
      .filter((entry) => names.has(entry.split("/").at(-1) ?? ""));
    const found: Array<AbsolutePath> = [];
    for (const entry of ignored) {
      const tracked = yield* git(repo, "ls-files", "--", entry);
      const info = yield* Effect.promise(() => lstat(join(repo, entry)).catch(() => null));
      if (tracked.trim() === "" && info?.isDirectory() === true) {
        found.push(AbsolutePath.make(join(repo, entry)));
      }
    }
    return found;
  });

const safety = (repo: AbsolutePath) =>
  Effect.gen(function* () {
    const remotes = lines(yield* git(repo, "remote"));
    if (remotes.length === 0) return { hasRemote: false, unpushedCommits: 0 };
    const unpushed = yield* git(repo, "log", "--branches", "--not", "--remotes", "--oneline");
    return { hasRemote: true, unpushedCommits: lines(unpushed).length };
  });

export class Git extends Context.Service<Git, GitApi>()("mac-cleanup/Git") {
  static readonly Live = Layer.succeed(Git, {
    locate,
    facts,
    worktrees,
    artifactDirs,
    safety,
    branchOnRemote: (repo, branch) =>
      git(repo, "branch", "-r", "--contains", branch).pipe(Effect.map((out) => out.trim() !== "")),
    gc: (repo) => exec("git", ["-C", repo, "gc", "--quiet"], slow).pipe(Effect.asVoid),
    pruneWorktrees: (repo) => git(repo, "worktree", "prune").pipe(Effect.asVoid),
    removeWorktree: (repo, worktree, discardChanges) =>
      git(repo, "worktree", "remove", ...(discardChanges ? ["--force"] : []), worktree).pipe(
        Effect.asVoid,
      ),
  });
}
