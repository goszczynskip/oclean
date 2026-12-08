import { basename, dirname } from "node:path";
import { type AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { RepoFacts, Safety } from "../../../domain/step.ts";
import type { ActionProposal } from "../../action.ts";
import type { OwnerRef } from "../../claim.ts";
import type { Guard } from "../../guard.ts";
import { ARTIFACT_RECENT_DAYS } from "../../rules/repos.ts";
import {
  ArchiveFacts,
  ArtifactsFacts,
  encoded,
  Kind,
  knownFrees,
  LocalBranchFacts,
  proposal,
  RemoteBranchFacts,
  RootFacts,
  TrashFacts,
  WorktreeFacts,
} from "./model.ts";

const DAY = 86_400;
const NONE = knownFrees(0);

const notProtected = (paths: readonly [AbsolutePath, ...Array<AbsolutePath>]): Guard => ({
  _tag: "NotProtected",
  paths,
});

const git = (repo: AbsolutePath, ...args: ReadonlyArray<string>) =>
  ({ _tag: "ToolCommand", argv: ["git", "-C", repo, ...args], cwd: null }) as const;

// One layer of a worktree's rebuildable folders: its dependencies (made by
// one tool; installed again) or its build artifacts (built again). Due when
// the repository is idle (it then runs on its own, and what changed this week
// is left alone); offered otherwise, for the owner to start.
export interface Layer {
  readonly facts: ArtifactsFacts;
  // The tool that installed them; null for build artifacts.
  readonly tool: string | null;
  readonly due: boolean;
}

const recentGuard = (paths: readonly [AbsolutePath, ...Array<AbsolutePath>], now: EpochSeconds) =>
  // Mole's recency: build products changed this week are in use.
  ({
    _tag: "NotModifiedSince",
    paths,
    since: EpochSeconds.make(Math.max(0, now - ARTIFACT_RECENT_DAYS * DAY)),
  }) as const;

const layerWhy = (layer: Layer) => {
  const name = basename(layer.facts.root);
  const what =
    layer.tool === null ? "build artifacts git ignores" : `dependencies ${layer.tool} installed`;
  return layer.due
    ? `${name}: ${what}, unused for a while.`
    : `${name}: ${what}; ${layer.tool === null ? "a build makes them again" : `${layer.tool} installs them again`}.`;
};

export const removeLayer = (owner: OwnerRef, layer: Layer, now: EpochSeconds) => {
  const { facts } = layer;
  const paths = facts.artifacts.map((artifact) => artifact.path) as [
    AbsolutePath,
    ...Array<AbsolutePath>,
  ];
  const bytes = facts.artifacts.reduce((sum, artifact) => sum + artifact.bytes, 0);
  return proposal({
    owner,
    kind: layer.tool === null ? Kind.RemoveArtifacts : Kind.RemoveDependencies,
    targets: paths,
    effect: { _tag: "ToolCommand", argv: ["rm", "-rf", ...paths], cwd: facts.root },
    risk: "Low",
    regenerates: layer.tool === null ? "Rebuilt" : "Redownloaded",
    frees: knownFrees(bytes),
    facts: encoded(ArtifactsFacts, facts),
    guards: layer.due ? [notProtected(paths), recentGuard(paths, now)] : [notProtected(paths)],
    consent: layer.due ? "Automatic" : "Required",
    why: layerWhy(layer),
    ...(layer.due ? {} : { due: false }),
  });
};

// What is offered but not due: the owner starts it, never a run on its own
// (engine/modes.ts), and it says why in its own words.
export const offered = (made: ActionProposal, why: string): ActionProposal => ({
  ...made,
  why,
  consent: "Required",
  due: false,
});

export const gitGc = (owner: OwnerRef, root: AbsolutePath, facts: RepoFacts) =>
  proposal({
    owner,
    kind: Kind.GitGc,
    targets: [root],
    effect: git(root, "gc", "--quiet"),
    risk: "Low",
    regenerates: "Unknown",
    frees: { _tag: "Unknown" },
    facts: encoded(RootFacts, { facts }),
    guards: [],
    consent: "Automatic",
    why: `${basename(root)}: git packs its objects and drops the unreachable ones.`,
  });

export const pruneWorktrees = (owner: OwnerRef, main: AbsolutePath) =>
  proposal({
    owner,
    kind: Kind.PruneWorktrees,
    targets: [main],
    effect: git(main, "worktree", "prune"),
    risk: "Low",
    regenerates: "Unknown",
    frees: NONE,
    facts: {},
    guards: [],
    consent: "Automatic",
    why: `${basename(main)}: git forgets worktrees whose folders are gone.`,
  });

export const archive = (
  owner: OwnerRef,
  root: AbsolutePath,
  facts: ArchiveFacts,
  into: AbsolutePath,
) =>
  proposal({
    owner,
    kind: Kind.Archive,
    targets: [root],
    effect: {
      _tag: "ToolCommand",
      argv: ["tar", "--zstd", "-c", "-C", dirname(root), basename(root)],
      cwd: into,
    },
    risk: "Low",
    regenerates: "Unknown",
    frees: NONE,
    facts: encoded(ArchiveFacts, facts),
    guards: [],
    consent: "Automatic",
    why: `${basename(root)}: unused for long; archived (without its rebuildable directories) before it may go.`,
  });

// Whether everything in it is somewhere else too.
const backedUp = (safety: Safety) => safety.hasRemote && safety.unpushedCommits === 0;

// `nested`: the repositories inside its folder it takes along (repos/nested.ts), named among its
// targets.
export const trashRepo = (
  owner: OwnerRef,
  root: AbsolutePath,
  facts: TrashFacts,
  {
    archived,
    nested,
  }: { readonly archived: boolean; readonly nested: ReadonlyArray<AbsolutePath> },
) =>
  proposal({
    owner,
    kind: archived ? Kind.TrashOriginal : Kind.TrashRepo,
    targets: [root, ...nested],
    effect: { _tag: "Trash", paths: [root] },
    risk: archived ? "Medium" : "High",
    regenerates: archived || backedUp(facts.safety) ? "Redownloaded" : "Lost",
    frees: knownFrees(facts.bytes),
    facts: encoded(TrashFacts, facts),
    guards: [notProtected([root])],
    consent: "Required",
    why: archived
      ? `${basename(root)}: unused for long and archived; the original goes to the Trash.`
      : `${basename(root)}: matches a delete rule; it goes to the Trash without an archive.`,
  });

// A worktree goes without loss when nothing in it is only there: no
// uncommitted change, and its commits are on a branch that stays (a named
// branch, which removing the worktree keeps), on its remote, or merged.
const worktreeComesBack = (facts: WorktreeFacts) =>
  !facts.facts.dirty && (facts.branch !== null || facts.branchOnRemote || facts.mergedPr !== null);

const worktreeWhy = (worktree: AbsolutePath, facts: WorktreeFacts, due: boolean) => {
  if (facts.mergedPr !== null) {
    return `${basename(worktree)}: its pull request #${facts.mergedPr.number} was merged.`;
  }
  return due
    ? `${basename(worktree)}: a worktree unused for a while.`
    : `${basename(worktree)}: a worktree${facts.facts.dirty ? " with uncommitted changes" : ""}.`;
};

export const removeWorktree = (
  owner: OwnerRef,
  worktree: AbsolutePath,
  facts: WorktreeFacts,
  due = true,
) =>
  proposal(
    {
      owner,
      kind: Kind.RemoveWorktree,
      targets: [worktree],
      effect: git(facts.mainRepo, "worktree", "remove", worktree),
      risk: "Medium",
      regenerates: worktreeComesBack(facts) ? "Redownloaded" : "Lost",
      frees: knownFrees(facts.bytes),
      facts: encoded(WorktreeFacts, facts),
      guards: [notProtected([worktree])],
      consent: "Required",
      why: worktreeWhy(worktree, facts, due),
      ...(due ? {} : { due: false }),
    },
    facts.mergedPr === null ? undefined : "merged",
  );

interface OnRemote {
  readonly pushed: boolean;
  // The remote default branch that has it ("origin/main").
  readonly inDefault?: string | null;
}

const branchWords = (chosen: OnRemote) => {
  if (chosen.inDefault !== undefined && chosen.inDefault !== null) {
    return `already in ${chosen.inDefault}`;
  }
  return chosen.pushed ? "a branch its remote has" : "a branch with commits only here";
};

// A merged branch's deletion is due; any other branch's is offered: it comes
// back from its remote when pushed there, else it is lost.
export const deleteLocalBranch = (
  owner: OwnerRef,
  main: AbsolutePath,
  facts: LocalBranchFacts,
  chosen: OnRemote | null = null,
) =>
  proposal(
    {
      owner,
      kind: Kind.DeleteLocalBranch,
      targets: [main],
      effect: git(main, "branch", "-D", facts.branch),
      risk: "Medium",
      regenerates: chosen === null || chosen.pushed ? "Redownloaded" : "Lost",
      frees: NONE,
      facts: encoded(LocalBranchFacts, facts),
      guards: [],
      consent: "Required",
      why:
        chosen === null
          ? `${facts.branch}: its pull request${facts.pr === null ? "" : ` #${facts.pr.number}`} was merged.`
          : `${facts.branch}: ${branchWords(chosen)}.`,
      ...(chosen === null ? {} : { due: false }),
    },
    facts.branch,
  );

// Deleted only where the remote still has the planned commit (the lease):
// due after its pull request was merged, offered for any other branch.
export const deleteRemoteBranch = (
  owner: OwnerRef,
  main: AbsolutePath,
  facts: RemoteBranchFacts,
  due = true,
) =>
  proposal(
    {
      owner,
      kind: Kind.DeleteRemoteBranch,
      targets: [main],
      effect: git(
        main,
        "push",
        `--force-with-lease=refs/heads/${facts.branch}:${facts.head}`,
        facts.remote,
        "--delete",
        `refs/heads/${facts.branch}`,
      ),
      risk: "External",
      regenerates: "Lost",
      frees: NONE,
      facts: encoded(RemoteBranchFacts, facts),
      guards: [],
      consent: "Required",
      why: due
        ? `${facts.branch} on ${facts.remote}: its pull request${facts.pr === null ? "" : ` #${facts.pr.number}`} was merged.`
        : `${facts.branch} on ${facts.remote}: deleted there for everyone.`,
      ...(due ? {} : { due: false }),
    },
    `${facts.remote}/${facts.branch}`,
  );
