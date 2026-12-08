// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { basename } from "node:path";
import { Schema } from "effect";
import { WITHHELD, WithheldFacts } from "../../withheld.ts";
import { AbsolutePath, Bytes, CommitSha, EpochSeconds } from "../../../domain/primitives.ts";
import { MergedPr, PrRef, RepoFacts, Safety } from "../../../domain/step.ts";
import { type ActionProposal, actionId } from "../../action.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { FactsSchema } from "../../driver.ts";
import { PrState } from "../../graph.ts";
import { ActionId, ActionKind, DriverId, NodeId, OwnerKey } from "../../ids.ts";

export const REPOS = DriverId.make("repos");

// A project: its main repository, wherever its worktrees are.
export const projectOwner = (main: AbsolutePath): OwnerRef => ({
  driver: REPOS,
  key: OwnerKey.make(main),
  label: basename(main),
});

export const mainOf = (owner: OwnerRef) => AbsolutePath.make(owner.key);

// The parts of a project's footprint: the main repository's working tree, its
// .git folder, each linked worktree and the rebuildable directories of all.
export const Facet = {
  Repo: "Repo",
  Git: "Git",
  Worktree: "Worktree",
  // Build output (dist, target, .next): rebuilt by a build.
  BuildProducts: "BuildProducts",
  // Installed dependencies (node_modules, .venv, vendor): installed again.
  Dependencies: "Dependencies",
  // Ignored by git, nothing tracked inside, but no rule names it.
  Ignored: "Ignored",
  // The same, named like secrets or credentials: only ever reported.
  IgnoredSecret: "IgnoredSecret",
} as const;

// Both come back: removed by the same step, left out of archives alike.
export const isRebuildable = (facet: string | null) =>
  facet === Facet.BuildProducts || facet === Facet.Dependencies;

// A project's graph (engine/graph.ts): the repository; its worktrees (the
// main checkout is one) with their dependencies (one node per tool), build
// artifacts and other ignored folders; its branches, each with where it is
// on its remote.
export const Nodes = {
  repo: NodeId.make("repo"),
  worktree: (path: string) => NodeId.make(`worktree:${path}`),
  dependencies: (root: string, tool: string) => NodeId.make(`dependencies:${root}#${tool}`),
  artifacts: (root: string) => NodeId.make(`artifacts:${root}`),
  ignored: (root: string) => NodeId.make(`ignored:${root}`),
  branch: (name: string) => NodeId.make(`branch:${name}`),
  remote: (upstream: string) => NodeId.make(`remote:${upstream}`),
} as const;

// "dependencies:<root>#pnpm" names pnpm.
export const toolOfNode = (id: string) => id.split("#").at(-1) ?? "unknown";

// Found walking the scan roots (or named by the run's worktree scope): only
// such repositories get steps of their own, as before the engine.
export const SCANNED = "scan_roots";

export const isScanned = (claim: Claim) =>
  claim.evidence.some((one) => one._tag === "ToolReported" && one.command === SCANNED);

export const Kind = {
  RemoveArtifacts: ActionKind.make("RemoveArtifacts"),
  RemoveDependencies: ActionKind.make("RemoveDependencies"),
  GitGc: ActionKind.make("GitGc"),
  PruneWorktrees: ActionKind.make("PruneWorktrees"),
  Archive: ActionKind.make("Archive"),
  TrashOriginal: ActionKind.make("TrashOriginal"),
  TrashRepo: ActionKind.make("TrashRepo"),
  RemoveWorktree: ActionKind.make("RemoveWorktree"),
  DeleteLocalBranch: ActionKind.make("DeleteLocalBranch"),
  DeleteRemoteBranch: ActionKind.make("DeleteRemoteBranch"),
  // An ignored folder no rule names, to the Trash (Deeper mode only).
  TrashIgnored: ActionKind.make("TrashIgnored"),
  // Not a step: what was looked at and left alone, and why.
  LeftAlone: ActionKind.make("LeftAlone"),
} as const;

const Artifact = Schema.Struct({ path: AbsolutePath, bytes: Bytes });

// `root`: the repository or worktree whose rebuildable directories they are.
export const ArtifactsFacts = Schema.Struct({
  root: AbsolutePath,
  facts: RepoFacts,
  artifacts: Schema.NonEmptyArray(Artifact),
});
export const RootFacts = Schema.Struct({ facts: RepoFacts });
const NoFacts = Schema.Struct({});
export const ArchiveFacts = Schema.Struct({ facts: RepoFacts, bytes: Bytes });
export const TrashFacts = Schema.Struct({ facts: RepoFacts, safety: Safety, bytes: Bytes });
// `mergedPr` set: removed because its pull request was merged, not for idling.
export const WorktreeFacts = Schema.Struct({
  facts: RepoFacts,
  mainRepo: AbsolutePath,
  branch: Schema.NullOr(Schema.String),
  branchOnRemote: Schema.Boolean,
  bytes: Bytes,
  mergedPr: Schema.NullOr(MergedPr),
});
export const LocalBranchFacts = Schema.Struct({
  branch: Schema.String,
  head: CommitSha,
  pr: Schema.NullOr(PrRef),
});
// `pr.state` Merged: the code host merged the head the lease names, so the
// branch's content is in the default branch (domain/safety.ts: Safe). Older
// steps have no state.
export const RemoteBranchFacts = Schema.Struct({
  remote: Schema.String,
  branch: Schema.String,
  head: CommitSha,
  pr: Schema.NullOr(Schema.Struct({ ...PrRef.fields, state: Schema.optionalKey(PrState) })),
});
const LeftAloneFacts = Schema.Struct({ reason: Schema.String });
export const IgnoredFacts = Schema.Struct({ root: AbsolutePath, plannedAt: EpochSeconds });

export type ArtifactsFacts = typeof ArtifactsFacts.Type;
export type WorktreeFacts = typeof WorktreeFacts.Type;
export type ArchiveFacts = typeof ArchiveFacts.Type;
export type TrashFacts = typeof TrashFacts.Type;
export type LocalBranchFacts = typeof LocalBranchFacts.Type;
export type RemoteBranchFacts = typeof RemoteBranchFacts.Type;

export const reposActions = new Map<ActionKind, FactsSchema>([
  [Kind.RemoveArtifacts, ArtifactsFacts],
  [Kind.RemoveDependencies, ArtifactsFacts],
  [Kind.GitGc, RootFacts],
  [Kind.PruneWorktrees, NoFacts],
  [Kind.Archive, ArchiveFacts],
  [Kind.TrashOriginal, TrashFacts],
  [Kind.TrashRepo, TrashFacts],
  [Kind.RemoveWorktree, WorktreeFacts],
  [Kind.DeleteLocalBranch, LocalBranchFacts],
  [Kind.DeleteRemoteBranch, RemoteBranchFacts],
  [Kind.TrashIgnored, IgnoredFacts],
  [Kind.LeftAlone, LeftAloneFacts],
  [WITHHELD.repos, WithheldFacts],
]);

// The facts as stored: what the schema encodes them to.
export const encoded = <A, I>(schema: Schema.Codec<A, I>, facts: A): ActionProposal["facts"] =>
  Schema.encodeSync(schema)(facts) as ActionProposal["facts"];

export type Draft = Omit<ActionProposal, "id">;

// The id of a worktree's removal after its pull request ends with it.
export const MERGED = "#merged";

// `detail` tells apart proposals of one kind on one target (two branches of
// one repository, a merged worktree's removal). Every repos action is its
// item's only (Default) mode; the engine derives whether it is ticked in
// advance unless the draft says.
export const proposal = (draft: Draft, detail?: string): ActionProposal => {
  const id = actionId(draft.owner, draft.kind, draft.targets[0]);
  return { id: detail === undefined ? id : ActionId.make(`${id}#${detail}`), ...draft };
};

// What was looked at and left alone: shown, never run.
export const leftAlone = (owner: OwnerRef, path: AbsolutePath, reason: string) =>
  proposal(
    {
      owner,
      kind: Kind.LeftAlone,
      targets: [path],
      effect: { _tag: "ReportOnly", hint: reason, open: null },
      risk: "Low",
      regenerates: "Unknown",
      frees: { _tag: "Unknown" },
      facts: { reason },
      guards: [],
      consent: "Required",
      why: `${basename(path)}: ${reason}.`,
    },
    reason,
  );

export const knownFrees = (bytes: number) => ({ _tag: "Known", bytes: Bytes.make(bytes) }) as const;
