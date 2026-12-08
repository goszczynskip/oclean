// Only the code host's word counts: without it nothing is proposed.
import { Effect } from "effect";
import { branchKey } from "../../../domain/keepTarget.ts";
import { Bytes, type AbsolutePath, type CommitSha } from "../../../domain/primitives.ts";
import { isKeyHeld, scopeCovers } from "../../../domain/records.ts";
import type { MergedPull } from "../../../strategy/PullRequests.ts";
import { reasonUnavailable } from "../../../strategy/availability.ts";
import type { ActionProposal } from "../../action.ts";
import { deleteLocalBranch, deleteRemoteBranch, removeWorktree } from "./actions.ts";
import { grossOf, type ProjectContext } from "./context.ts";
import { leftAlone } from "./model.ts";
import { isKept } from "./policy.ts";

interface Candidate {
  readonly branch: string;
  readonly head: CommitSha;
  readonly worktree: AbsolutePath | null;
}

const subjectOf = (context: ProjectContext, candidate: Candidate) =>
  candidate.worktree ?? context.main;

const skip = (context: ProjectContext, candidate: Candidate, reason: string) => [
  leftAlone(context.owned.owner, subjectOf(context, candidate), reason),
];

// A run over a worktree looks only at the branch the worktree has checked out.
const inScope = (context: ProjectContext, candidate: Candidate) =>
  context.scope._tag !== "Worktree" ||
  (candidate.worktree !== null && scopeCovers(context.scope, candidate.worktree));

const candidatesOf = (context: ProjectContext) =>
  Effect.gen(function* () {
    const { git, branches } = context.env;
    const worktrees = yield* git.worktrees(context.main);
    const at = new Map(
      worktrees.flatMap((worktree) =>
        worktree.branch === null || worktree.prunable ? [] : [[worktree.branch, worktree.path]],
      ),
    );
    const local = yield* branches.local(context.main);
    return local
      .map((branch) => ({
        branch: branch.name,
        head: branch.head,
        worktree: at.get(branch.name) ?? null,
      }))
      .filter((candidate) => inScope(context, candidate));
  });

// The newest merged pull request the branch has not moved past.
const mergedAt = (
  context: ProjectContext,
  candidate: Candidate,
  pulls: ReadonlyArray<MergedPull>,
) =>
  Effect.gen(function* () {
    for (const pull of pulls) {
      const behind = yield* context.env.branches
        .reaches(context.main, candidate.head, pull.headRefOid)
        .pipe(Effect.orElseSucceed(() => false));
      if (behind) return pull;
    }
    return null;
  });

// Why the worktree must stay; null when it may go.
const worktreeBlocker = (context: ProjectContext, candidate: Candidate) =>
  Effect.gen(function* () {
    if (candidate.worktree === null) return { blocker: null, facts: null };
    if (isKept(candidate.worktree, context.config, context.holds)) {
      return { blocker: "its worktree is kept", facts: null };
    }
    const facts = yield* context.facts(candidate.worktree);
    if (facts.dirty) return { blocker: "its worktree has uncommitted or untracked files", facts };
    if (facts.head !== candidate.head) {
      return { blocker: "its worktree is not at the branch's head", facts };
    }
    return { blocker: null, facts };
  });

const remoteBranch = (context: ProjectContext, candidate: Candidate) =>
  Effect.gen(function* () {
    const { branches } = context.env;
    const remote = yield* branches.remoteOf(context.main, candidate.branch);
    if (remote === null) return null;
    const head = yield* branches.remoteHead(context.main, remote, candidate.branch);
    return head === null ? null : { remote, head };
  });

const proposalsFor = (
  context: ProjectContext,
  candidate: Candidate,
  pull: MergedPull,
  facts: Effect.Success<ReturnType<typeof worktreeBlocker>>["facts"],
) =>
  Effect.gen(function* () {
    const { owner } = context.owned;
    const pr = { number: pull.number, url: pull.url };
    const remote = yield* remoteBranch(context, candidate);
    const removal =
      candidate.worktree === null || facts === null
        ? []
        : [
            removeWorktree(owner, candidate.worktree, {
              facts,
              mainRepo: context.main,
              branch: candidate.branch,
              branchOnRemote: remote !== null,
              bytes: Bytes.make(grossOf(context, candidate.worktree)),
              mergedPr: { ...pr, headRefOid: pull.headRefOid },
            }),
          ];
    const local = deleteLocalBranch(owner, context.main, {
      branch: candidate.branch,
      head: candidate.head,
      pr,
    });
    const onRemote =
      context.config.deleteRemoteBranches && remote !== null && remote.head === pull.headRefOid
        ? [
            deleteRemoteBranch(owner, context.main, {
              ...remote,
              branch: candidate.branch,
              pr: { ...pr, state: "Merged" },
            }),
          ]
        : [];
    return [...removal, local, ...onRemote];
  });

interface Spared {
  readonly spared: ReadonlySet<string>;
  readonly stashed: ReadonlySet<string>;
}

const judge = (context: ProjectContext, around: Spared, candidate: Candidate) =>
  Effect.gen(function* () {
    if (around.spared.has(candidate.branch)) return [];
    if (isKeyHeld(context.holds, "Branch", branchKey(context.main, candidate.branch))) return [];
    const pulls = yield* context.env.pulls.merged(context.main, candidate.branch);
    const pull = yield* mergedAt(context, candidate, pulls);
    const newest = pulls[0];
    if (pull === null) {
      if (newest === undefined) return [];
      return skip(
        context,
        candidate,
        `${candidate.branch} has commits after pull request #${newest.number}`,
      );
    }
    if (pull.baseRefName === candidate.branch) return [];
    const merged = `pull request #${pull.number} was merged, but`;
    if (around.stashed.has(candidate.branch)) {
      return skip(context, candidate, `${merged} ${candidate.branch} has a stash entry`);
    }
    const worktree = yield* worktreeBlocker(context, candidate);
    if (worktree.blocker !== null) return skip(context, candidate, `${merged} ${worktree.blocker}`);
    return yield* proposalsFor(context, candidate, pull, worktree.facts);
  }).pipe(
    Effect.catchTags({
      CommandFailed: (error) => Effect.succeed(skip(context, candidate, error.message)),
      PullRequestsError: (error) => Effect.succeed(skip(context, candidate, error.message)),
    }),
  );

const judgeAll = (context: ProjectContext) =>
  Effect.gen(function* () {
    const candidates = yield* candidatesOf(context);
    if (candidates.length === 0) return [];
    const { branches } = context.env;
    const checkedOut = yield* branches.checkedOut(context.main);
    const around: Spared = {
      spared: new Set([
        ...(yield* branches.defaults(context.main)),
        ...(checkedOut === null ? [] : [checkedOut]),
      ]),
      stashed: new Set(yield* branches.stashed(context.main)),
    };
    const judged = yield* Effect.forEach(
      candidates,
      (candidate) => judge(context, around, candidate),
      {
        concurrency: 4,
      },
    );
    return judged.flat();
  });

// The project's merged pull requests' proposals: none when the source is off
// or the code host cannot be asked; a project scope asks only for its own.
export const mergedProposals = (context: ProjectContext) =>
  Effect.gen(function* () {
    if (!context.mergedPrs) return [];
    if (context.scope._tag === "Project" && !context.covers(context.main)) return [];
    if (reasonUnavailable(yield* context.env.pulls.availability) !== null) return [];
    return yield* judgeAll(context);
  }).pipe(
    Effect.catchTag("CommandFailed", (error) =>
      Effect.succeed([leftAlone(context.owned.owner, context.main, error.message)]),
    ),
    Effect.map((all): ReadonlyArray<ActionProposal> => all),
  );
