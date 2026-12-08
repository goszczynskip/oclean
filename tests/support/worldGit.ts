// Git and its branches over the machine in memory (world.ts): what git says
// of each fake repository and worktree, and its own refusals.
import { Effect, Layer } from "effect";
import { AbsolutePath, CommitSha, EpochSeconds } from "../../src/domain/primitives.ts";
import { CommandFailed } from "../../src/errors.ts";
import { Branches, type BranchesApi } from "../../src/system/Branches.ts";
import { Git } from "../../src/system/Git.ts";
import type { World } from "./world.ts";

const failed = (command: string, message: string) => new CommandFailed({ command, message });

// The repository or worktree nearest above `path`, as git finds it.
const locate = (world: World, path: string) => {
  const holder = [...world.repos.values()]
    .filter((repo) => path === repo.path || path.startsWith(`${repo.path}/`))
    .toSorted((a, b) => b.path.length - a.path.length)[0];
  return holder === undefined
    ? null
    : { root: AbsolutePath.make(holder.path), main: AbsolutePath.make(holder.main ?? holder.path) };
};

export const gitLayer = (world: World) =>
  Layer.succeed(Git, {
    locate: (path) => Effect.sync(() => locate(world, path)),
    facts: (path) =>
      world.repo(path).pipe(
        Effect.map((repo) => ({
          lastActivity: EpochSeconds.make(repo.lastActivity),
          head: repo.head === null ? null : CommitSha.make(repo.head),
          dirty: repo.dirty,
        })),
      ),
    worktrees: (main) =>
      Effect.succeed(
        [...world.repos.values(), ...[...world.vanished].map((path) => ({ path, main }))]
          .filter((repo) => repo.main === main)
          .map((repo) => ({
            path: AbsolutePath.make(repo.path),
            branch: "branch" in repo ? (repo.branch ?? null) : null,
            prunable: world.vanished.has(repo.path),
          })),
      ),
    artifactDirs: (path) =>
      world
        .repo(path)
        .pipe(Effect.map((repo) => repo.artifacts.map((artifact) => AbsolutePath.make(artifact)))),
    safety: (path) =>
      world
        .repo(path)
        .pipe(Effect.map((repo) => ({ hasRemote: repo.hasRemote, unpushedCommits: 0 }))),
    branchOnRemote: () => Effect.succeed(false),
    gc: (path) => Effect.sync(() => void world.gcs.push(path)),
    pruneWorktrees: () => Effect.sync(() => world.vanished.clear()),
    removeWorktree: (_, worktree, discardChanges) =>
      world
        .repo(worktree)
        .pipe(
          Effect.flatMap((repo) =>
            repo.dirty && !discardChanges
              ? Effect.fail(failed("git worktree remove", "contains modified files"))
              : Effect.sync(() => void world.repos.delete(worktree)),
          ),
        ),
  });

const branchesOf = (world: World, repo: string) => {
  const found = world.branches.get(repo) ?? new Map<string, string>();
  world.branches.set(repo, found);
  return found;
};

const checkedOutIn = (world: World, repo: string, branch: string) =>
  [...world.repos.values()].some((found) => found.main === repo && found.branch === branch);

// Git's own refusals: a branch checked out in a worktree is not deleted, and a
// remote branch moved since is not deleted (the push's lease).
const branchesOfWorld = (world: World): BranchesApi => {
  const api: Omit<BranchesApi, "refs"> = {
    local: (repo) =>
      Effect.sync(() =>
        [...branchesOf(world, repo)].map(([name, head]) => ({ name, head: CommitSha.make(head) })),
      ),
    checkedOut: (repo) => Effect.sync(() => world.repos.get(repo)?.branch ?? null),
    defaults: (repo) => Effect.sync(() => world.defaultBranches.get(repo) ?? []),
    stashed: (repo) => Effect.sync(() => world.stashes.get(repo) ?? []),
    reaches: (_, commit, descendant) =>
      Effect.sync(
        () => commit === descendant || world.ancestors.get(descendant)?.has(commit) === true,
      ),
    remoteOf: (repo) => Effect.sync(() => (world.remoteBranches.has(repo) ? "origin" : null)),
    // Every local branch tracks origin's of its name, when origin has it.
    tracking: (repo) =>
      Effect.sync(() => {
        const remote = world.remoteBranches.get(repo) ?? new Map<string, string>();
        return new Map(
          [...branchesOf(world, repo).keys()].flatMap((name) => {
            const head = remote.get(name);
            return head === undefined
              ? []
              : [
                  [
                    name,
                    {
                      upstream: `origin/${name}`,
                      remote: "origin",
                      branch: name,
                      head: CommitSha.make(head),
                    },
                  ] as const,
                ];
          }),
        );
      }),
    remoteHead: (repo, _, branch) =>
      Effect.sync(() => {
        const head = world.remoteBranches.get(repo)?.get(branch);
        return head === undefined ? null : CommitSha.make(head);
      }),
    deleteLocal: (repo, branch) =>
      checkedOutIn(world, repo, branch)
        ? Effect.fail(failed("git branch -D", `${branch} is checked out in a worktree`))
        : Effect.sync(() => {
            branchesOf(world, repo).delete(branch);
            world.branchLog.push(`local ${branch}`);
          }),
    deleteRemote: (repo, remote, branch, expected) => {
      const on = world.remoteBranches.get(repo);
      return on?.get(branch) === expected
        ? Effect.sync(() => {
            on.delete(branch);
            world.branchLog.push(`${remote} ${branch}`);
          })
        : Effect.fail(failed("git push --delete", "stale info"));
    },
  };
  // As git reads them: all at once.
  // origin's default branches where origin has them.
  const defaultHeads = (repo: AbsolutePath) =>
    Effect.map(api.defaults(repo), (names) =>
      names.flatMap((name) => {
        const head = world.remoteBranches.get(repo)?.get(name);
        return head === undefined ? [] : [{ name: `origin/${name}`, head: CommitSha.make(head) }];
      }),
    );
  const refs = (repo: AbsolutePath) =>
    Effect.all({
      local: api.local(repo),
      tracking: api.tracking(repo),
      defaults: api.defaults(repo),
      defaultHeads: defaultHeads(repo),
    });
  return { ...api, refs };
};

export const branchesLayer = (world: World) => Layer.succeed(Branches, branchesOfWorld(world));
