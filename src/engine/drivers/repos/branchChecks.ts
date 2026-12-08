import { Effect } from "effect";
import { branchKey } from "../../../domain/keepTarget.ts";
import type { AbsolutePath, CommitSha, EpochSeconds } from "../../../domain/primitives.ts";
import { isKeyHeld } from "../../../domain/records.ts";
import type { PrRef } from "../../../domain/step.ts";
import type { CommandFailed, PullRequestsError } from "../../../errors.ts";
import type { DriverError } from "../../driver.ts";
import type { Host } from "../../host.ts";
import type { ReposEnvApi } from "./env.ts";
import type { LocalBranchFacts, RemoteBranchFacts, WorktreeFacts } from "./model.ts";
import { isKept } from "./policy.ts";

export type Check = Effect.Effect<
  string | null,
  CommandFailed | PullRequestsError | DriverError,
  Host
>;

// The first reason found, checked in order; null when none holds.
const firstOf = (checks: ReadonlyArray<Check>): Check =>
  Effect.gen(function* () {
    for (const check of checks) {
      const reason = yield* check;
      if (reason !== null) return reason;
    }
    return null;
  });

const branchHeld = (
  env: ReposEnvApi,
  repo: AbsolutePath,
  branch: string,
  now: EpochSeconds,
): Check =>
  env
    .holds(now)
    .pipe(
      Effect.map((holds) =>
        isKeyHeld(holds, "Branch", branchKey(repo, branch)) ? "it is kept" : null,
      ),
    );

const stillMerged = (
  env: ReposEnvApi,
  repo: AbsolutePath,
  facts: { readonly branch: string; readonly pr: PrRef | null; readonly head: CommitSha },
): Check =>
  Effect.gen(function* () {
    const { pr } = facts;
    if (pr === null) return "it has no merged pull request";
    const pulls = yield* env.pulls.merged(repo, facts.branch);
    const pull = pulls.find((found) => found.number === pr.number);
    if (pull === undefined) return `pull request #${pr.number} is no longer merged`;
    const behind = yield* env.branches.reaches(repo, facts.head, pull.headRefOid);
    return behind ? null : `the branch has commits after pull request #${pr.number}`;
  });

const branchSpared = (env: ReposEnvApi, repo: AbsolutePath, branch: string): Check =>
  Effect.gen(function* () {
    if ((yield* env.branches.defaults(repo)).includes(branch)) return "it is a default branch";
    return (yield* env.branches.stashed(repo)).includes(branch) ? "it has a stash entry" : null;
  });

const notCheckedOut = (env: ReposEnvApi, repo: AbsolutePath, branch: string): Check =>
  Effect.gen(function* () {
    if ((yield* env.branches.checkedOut(repo)) === branch)
      return "it is checked out in the repository";
    const worktrees = yield* env.git.worktrees(repo);
    return worktrees.some((worktree) => worktree.branch === branch)
      ? "it is checked out in a worktree"
      : null;
  });

const localAt = (env: ReposEnvApi, repo: AbsolutePath, branch: string, head: CommitSha): Check =>
  Effect.gen(function* () {
    const found = (yield* env.branches.local(repo)).find((local) => local.name === branch);
    if (found === undefined) return "the branch is already gone";
    return found.head === head ? null : "the branch moved since it was planned";
  });

// A branch deleted after its pull request was merged is checked against the
// pull request; one the owner chose (no pull request in its facts) only
// against where it was and what spares it.
export const localBranchCheck = (
  env: ReposEnvApi,
  repo: AbsolutePath,
  facts: LocalBranchFacts,
  now: EpochSeconds,
): Check =>
  firstOf([
    branchHeld(env, repo, facts.branch, now),
    localAt(env, repo, facts.branch, facts.head),
    notCheckedOut(env, repo, facts.branch),
    branchSpared(env, repo, facts.branch),
    ...(facts.pr === null ? [] : [stillMerged(env, repo, facts)]),
  ]);

const remoteAt = (env: ReposEnvApi, repo: AbsolutePath, facts: RemoteBranchFacts): Check =>
  env.branches
    .remoteHead(repo, facts.remote, facts.branch)
    .pipe(
      Effect.map((now) =>
        now === null || now === facts.head
          ? null
          : `the branch moved on ${facts.remote} since it was planned`,
      ),
    );

// A local branch with commits after the merged one would push to it again.
const localNotAhead = (env: ReposEnvApi, repo: AbsolutePath, facts: RemoteBranchFacts): Check =>
  Effect.gen(function* () {
    const found = (yield* env.branches.local(repo)).find((local) => local.name === facts.branch);
    if (found === undefined) return null;
    const behind = yield* env.branches.reaches(repo, found.head, facts.head);
    return behind ? null : "the local branch has commits after the pull request";
  });

const remoteAllowed = (env: ReposEnvApi): Check =>
  env.config.pipe(
    Effect.map((config) =>
      config.deleteRemoteBranches ? null : "repos.delete_remote_branches is off",
    ),
  );

// After a merged pull request, as repos.delete_remote_branches allows; one the
// owner chose and confirmed, wherever the remote branch still is where it was.
export const remoteBranchCheck = (
  env: ReposEnvApi,
  repo: AbsolutePath,
  facts: RemoteBranchFacts,
  now: EpochSeconds,
): Check =>
  facts.pr === null
    ? firstOf([
        branchHeld(env, repo, facts.branch, now),
        branchSpared(env, repo, facts.branch),
        remoteAt(env, repo, facts),
      ])
    : firstOf([
        remoteAllowed(env),
        branchHeld(env, repo, facts.branch, now),
        branchSpared(env, repo, facts.branch),
        stillMerged(env, repo, facts),
        localNotAhead(env, repo, facts),
        remoteAt(env, repo, facts),
      ]);

const worktreeKept = (env: ReposEnvApi, path: AbsolutePath, now: EpochSeconds): Check =>
  Effect.gen(function* () {
    const config = yield* env.config;
    return isKept(path, config, yield* env.holds(now)) ? "it is kept" : null;
  });

const worktreeAsPlanned = (env: ReposEnvApi, path: AbsolutePath, facts: WorktreeFacts): Check =>
  Effect.gen(function* () {
    if (!(yield* env.exists(path))) return "it no longer exists";
    const now = yield* env.git.facts(path);
    if (now.dirty) return "it has uncommitted or untracked files";
    if (now.head !== facts.facts.head) return "its HEAD moved since it was planned";
    const listed = (yield* env.git.worktrees(facts.mainRepo)).find((one) => one.path === path);
    return listed?.branch === facts.branch ? null : "it has another branch checked out";
  });

// A worktree removed after its pull request: checked against the pull request
// rather than against idleness.
export const mergedWorktreeCheck = (
  env: ReposEnvApi,
  path: AbsolutePath,
  facts: WorktreeFacts,
  now: EpochSeconds,
): Check => {
  const { branch, mergedPr } = facts;
  const head = facts.facts.head;
  if (branch === null || mergedPr === null || head === null) {
    return Effect.succeed("it has no merged pull request");
  }
  const pr = { number: mergedPr.number, url: mergedPr.url };
  return firstOf([
    worktreeKept(env, path, now),
    branchHeld(env, facts.mainRepo, branch, now),
    worktreeAsPlanned(env, path, facts),
    branchSpared(env, facts.mainRepo, branch),
    stillMerged(env, facts.mainRepo, { branch, pr, head }),
  ]);
};
