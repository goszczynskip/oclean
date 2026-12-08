import { basename } from "node:path";
import { Effect } from "effect";
import { isAtOrUnder } from "../../../domain/paths.ts";
import type { AbsolutePath, CommitSha } from "../../../domain/primitives.ts";
import type { RepoFacts } from "../../../domain/step.ts";
import { reasonUnavailable } from "../../../strategy/availability.ts";
import type { PullRequestState } from "../../../strategy/PullRequests.ts";
import type { RemoteHead, Tracking } from "../../../system/Branches.ts";
import type { Worktree } from "../../../system/Git.ts";
import type { ActionProposal } from "../../action.ts";
import type { NodeAt, OwnerNode, PullRequestLink } from "../../graph.ts";
import type { NodeId } from "../../ids.ts";
import type { ProjectContext } from "./context.ts";
import { Kind, LocalBranchFacts, Nodes, RemoteBranchFacts, toolOfNode } from "./model.ts";
import { decodeFactsOption } from "../../effects.ts";

const under = (parent: NodeId | null) =>
  parent === null ? null : ({ _tag: "Node", id: parent } as const);

const node = (
  id: NodeId,
  parent: NodeId | null,
  label: string,
  facts: OwnerNode["facts"],
): OwnerNode => ({ id, parent: under(parent), label, facts });

// The worktree folders the project claimed, the deepest first.
const worktreeRoots = (context: ProjectContext) =>
  context.owned.claims
    .map(({ claim }) => claim)
    .filter((claim) => claim.node?.startsWith("worktree:") === true)
    .map((claim) => claim.path)
    .toSorted((a, b) => b.length - a.length);

const worktreeNodes = (context: ProjectContext, listed: ReadonlyArray<Worktree>) =>
  Effect.gen(function* () {
    const branchOf = new Map(listed.map((one) => [one.path as string, one.branch]));
    const checkedOut = yield* context.env.branches
      .checkedOut(context.main)
      .pipe(Effect.orElseSucceed(() => null));
    return yield* Effect.forEach(worktreeRoots(context), (path) =>
      Effect.gen(function* () {
        const facts = yield* context.facts(path).pipe(Effect.option);
        const main = path === context.main;
        return node(Nodes.worktree(path), Nodes.repo, main ? "main checkout" : basename(path), {
          _tag: "Worktree",
          path,
          main,
          branch: main ? checkedOut : (branchOf.get(path) ?? null),
          dirty: facts._tag === "Some" ? changesOf(facts.value) : null,
        });
      }),
    );
  });

const changesOf = (facts: RepoFacts) => facts.changes ?? (facts.dirty ? 1 : 0);

// The layers the claims name: each worktree's dependencies, build artifacts
// and ignored folders.
const layerNodes = (context: ProjectContext) => {
  const roots = worktreeRoots(context);
  const ids = new Map<string, AbsolutePath>();
  for (const { claim } of context.owned.claims) {
    if (claim.node === undefined || claim.node.startsWith("worktree:")) continue;
    if (claim.node === Nodes.repo) continue;
    const root = roots.find((one) => isAtOrUnder(claim.path, one));
    if (root !== undefined) ids.set(claim.node, root);
  }
  return [...ids].map(([id, root]): OwnerNode => {
    const parent = Nodes.worktree(root);
    const at = id as NodeId;
    if (at === Nodes.artifacts(root))
      return node(at, parent, "build artifacts", { _tag: "BuildArtifacts" });
    if (at === Nodes.ignored(root)) return node(at, parent, "ignored by git", { _tag: "Ignored" });
    const tool = toolOfNode(at);
    return node(at, parent, `${tool} dependencies`, { _tag: "Dependencies", tool });
  });
};

export interface BranchInfo {
  readonly name: string;
  readonly head: LocalBranchFacts["head"];
  readonly tracking: Tracking | null;
  // Its remote has its head: its upstream, or a remote's default branch.
  readonly pushed: boolean;
  // The remote default branch that has it when its upstream does not
  // ("origin/main"); null otherwise.
  readonly inDefault: string | null;
  readonly pr: PullRequestLink | null;
}

// The newest pull request opened from the branch, of any state.
const prOf = (states: ReadonlyArray<PullRequestState>, branch: string): PullRequestLink | null => {
  const found = states
    .filter((one) => one.branch === branch)
    .toSorted((a, b) => b.number - a.number)[0];
  return found === undefined ? null : { number: found.number, state: found.state, url: found.url };
};

const statesOf = (context: ProjectContext) =>
  Effect.gen(function* () {
    if (!context.mergedPrs) return [];
    if (reasonUnavailable(yield* context.env.pulls.availability) !== null) return [];
    return yield* context.env.pulls.states(context.main).pipe(Effect.orElseSucceed(() => []));
  });

const reaches = (context: ProjectContext, head: BranchInfo["head"], on: CommitSha) =>
  head === on
    ? Effect.succeed(true)
    : context.env.branches.reaches(context.main, head, on).pipe(Effect.orElseSucceed(() => false));

// Where its remote has its head (or more): its upstream ("its remote has
// it"), else a remote's default branch as last fetched ("already in
// origin/main": merged there, or branched off it and never committed to);
// null when its commits are only here.
const onRemoteOf = (
  context: ProjectContext,
  head: BranchInfo["head"],
  tracking: Tracking | null,
  defaults: ReadonlyArray<RemoteHead>,
) =>
  Effect.gen(function* () {
    const upstream = tracking?.head ?? null;
    if (upstream !== null && (yield* reaches(context, head, upstream))) {
      return { _tag: "Upstream" } as const;
    }
    for (const one of defaults) {
      if (yield* reaches(context, head, one.head))
        return { _tag: "Default", name: one.name } as const;
    }
    return null;
  });

// The repository's local branches with what the graph says of them; none
// when git cannot list them.
export const branchesOf = (context: ProjectContext) =>
  Effect.gen(function* () {
    const { branches } = context.env;
    const refs = yield* branches.refs(context.main);
    const states = yield* statesOf(context);
    return yield* Effect.forEach(refs.local, (branch) =>
      Effect.gen(function* () {
        const tracking = refs.tracking.get(branch.name) ?? null;
        const onRemote = yield* onRemoteOf(context, branch.head, tracking, refs.defaultHeads);
        return {
          name: branch.name,
          head: branch.head,
          tracking,
          pushed: onRemote !== null,
          inDefault: onRemote?._tag === "Default" ? onRemote.name : null,
          pr: prOf(states, branch.name),
        } satisfies BranchInfo;
      }),
    );
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<BranchInfo> => []));

const branchNodes = (found: ReadonlyArray<BranchInfo>) =>
  found.flatMap((branch): ReadonlyArray<OwnerNode> => {
    const own = node(Nodes.branch(branch.name), Nodes.repo, branch.name, {
      _tag: "Branch",
      name: branch.name,
      pr: branch.pr,
      upstream: branch.tracking?.upstream ?? null,
      pushed: branch.pushed,
    });
    const { tracking } = branch;
    if (tracking === null || tracking.head === null) return [own];
    const remote = node(Nodes.remote(tracking.upstream), own.id, tracking.upstream, {
      _tag: "RemoteBranch",
      remote: tracking.remote,
      name: tracking.branch,
    });
    return [own, remote];
  });

export const projectNodes = (
  context: ProjectContext,
  listed: ReadonlyArray<Worktree>,
  branches: ReadonlyArray<BranchInfo>,
) =>
  Effect.gen(function* () {
    const repo = node(Nodes.repo, null, context.owned.owner.label, { _tag: "Repo" });
    return [
      repo,
      ...(yield* worktreeNodes(context, listed)),
      ...layerNodes(context),
      ...branchNodes(branches),
    ];
  });

// The node a repos proposal acts on, and whether it removes it whole.
const nodeOf = (context: ProjectContext, proposal: ActionProposal): NodeAt | null => {
  const [target] = proposal.targets;
  switch (proposal.kind) {
    case Kind.RemoveArtifacts:
    case Kind.RemoveDependencies: {
      const claimed = context.owned.claims.find(({ claim }) => claim.path === target)?.claim.node;
      return claimed === undefined ? null : { id: claimed, whole: true };
    }
    case Kind.RemoveWorktree:
      return { id: Nodes.worktree(target), whole: true };
    case Kind.GitGc:
    case Kind.PruneWorktrees:
    case Kind.Archive:
      return { id: Nodes.repo, whole: false };
    case Kind.TrashOriginal:
    case Kind.TrashRepo:
      return { id: Nodes.repo, whole: true };
    case Kind.DeleteLocalBranch: {
      const facts = decodeFactsOption(proposal, LocalBranchFacts);
      return facts._tag === "None" ? null : { id: Nodes.branch(facts.value.branch), whole: true };
    }
    case Kind.DeleteRemoteBranch: {
      const facts = decodeFactsOption(proposal, RemoteBranchFacts);
      if (facts._tag === "None") return null;
      return { id: Nodes.remote(`${facts.value.remote}/${facts.value.branch}`), whole: true };
    }
    default:
      return proposal.node ?? null;
  }
};

// Each proposal at its node, when the graph has that node.
export const placed = (
  context: ProjectContext,
  nodes: ReadonlyArray<OwnerNode>,
  proposals: ReadonlyArray<ActionProposal>,
): ReadonlyArray<ActionProposal> => {
  const known = new Set(nodes.map((one) => one.id as string));
  return proposals.map((proposal) => {
    const at = nodeOf(context, proposal);
    if (at === null || !known.has(at.id)) {
      const { node: _dropped, ...rest } = proposal;
      return rest;
    }
    return { ...proposal, node: at };
  });
};
