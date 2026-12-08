// A path belongs to the project whose folder holds it, the nearest one when folders nest.
import { Clock, Effect } from "effect";
import { isAtOrUnder } from "../../../domain/paths.ts";
import { type AbsolutePath, Bytes, EpochSeconds } from "../../../domain/primitives.ts";
import { type HoldRecord, type RunScope, scopeCovers } from "../../../domain/records.ts";
import type { RunningPart } from "../../../domain/running.ts";
import type { RepoFacts } from "../../../domain/step.ts";
import type { CommandFailed } from "../../../errors.ts";
import type { Claim } from "../../claim.ts";
import type { OwnedView, SurveyContext } from "../../driver.ts";
import type { OwnershipMap } from "../../ownership.ts";
import type { BranchesApi, Refs } from "../../../system/Branches.ts";
import { once } from "../../../system/once.ts";
import { bytesOf } from "../../walker.ts";
import { type ReposEnvApi, scopeOf } from "./env.ts";
import { Facet, isRebuildable, isScanned, mainOf, REPOS } from "./model.ts";
import type { ReposConfig } from "./section.ts";

export interface ProjectContext {
  readonly env: ReposEnvApi;
  readonly config: ReposConfig;
  // config.json `sources.merged_prs`: look for merged pull requests at all.
  readonly mergedPrs: boolean;
  readonly now: EpochSeconds;
  readonly holds: ReadonlyArray<HoldRecord>;
  // What the run looks at.
  readonly scope: RunScope;
  // What runs this cleanup (domain/running.ts): a repository holding it is left as it is.
  readonly running: ReadonlyArray<RunningPart>;
  readonly owned: OwnedView;
  readonly main: AbsolutePath;
  // Whether a repository or worktree is part of the run's scope.
  readonly covers: (path: AbsolutePath) => boolean;
  // What git says of a repository or worktree, asked once per survey of it.
  readonly facts: (path: AbsolutePath) => Effect.Effect<RepoFacts, CommandFailed>;
}

// A repository's refs (one `git for-each-ref`), checked-out branch and stash
// entries read once per survey of its project, however many layers ask; the
// rest of git is asked as before (verify and execute always ask afresh).
const branchesOnce = (branches: BranchesApi): BranchesApi => {
  const refs = once<Refs, CommandFailed>();
  const heads = once<string | null, CommandFailed>();
  const stashes = once<ReadonlyArray<string>, CommandFailed>();
  const refsOf = (repo: AbsolutePath) => refs(repo, branches.refs(repo));
  return {
    ...branches,
    refs: refsOf,
    local: (repo) => Effect.map(refsOf(repo), (found) => found.local),
    tracking: (repo) => Effect.map(refsOf(repo), (found) => found.tracking),
    defaults: (repo) => Effect.map(refsOf(repo), (found) => found.defaults),
    checkedOut: (repo) => heads(repo, branches.checkedOut(repo)),
    stashed: (repo) => stashes(repo, branches.stashed(repo)),
  };
};

// Each path's facts asked once, however many proposals read them.
const factsOnce = (env: ReposEnvApi) => {
  const facts = once<RepoFacts, CommandFailed>();
  return (path: AbsolutePath) => facts(path, env.git.facts(path));
};

const isFolder = (claim: Claim) =>
  claim.owner.driver === REPOS && (claim.facet === Facet.Repo || claim.facet === Facet.Worktree);

// Every repository and worktree folder the repos driver claimed.
export const folders = (map: OwnershipMap) =>
  [...map.claims.values()].filter((claim) => isFolder(claim));

// The main repository of the project whose folder holds `path`; null outside them.
const projectAt = (map: OwnershipMap, path: AbsolutePath) => {
  const nearest = folders(map)
    .filter((claim) => isAtOrUnder(path, claim.path))
    .toSorted((a, b) => b.path.length - a.path.length);
  return nearest[0] === undefined ? null : mainOf(nearest[0].owner);
};

export const coversOf = (scope: RunScope, map: OwnershipMap) => {
  if (scope._tag !== "Project") return (path: AbsolutePath) => scopeCovers(scope, path);
  const main = projectAt(map, scope.path);
  if (main === null) return (path: AbsolutePath) => scopeCovers(scope, path);
  return (path: AbsolutePath) => projectAt(map, path) === main;
};

export const nowSeconds = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => EpochSeconds.make(Math.floor(millis / 1000))),
);

export const projectContext = (env: ReposEnvApi, owned: OwnedView, survey: SurveyContext) =>
  Effect.gen(function* () {
    return {
      env: { ...env, branches: branchesOnce(env.branches) },
      config: yield* env.config,
      mergedPrs: (yield* env.sources).mergedPrs,
      now: survey.now,
      holds: yield* env.holds(survey.now),
      scope: scopeOf(survey),
      running: survey.running,
      owned,
      main: mainOf(owned.owner),
      covers: coversOf(scopeOf(survey), owned.map),
      facts: factsOnce(env),
    } satisfies ProjectContext;
  });

// What `du` says of the whole folder, nested claims included.
export const grossOf = (context: ProjectContext, path: AbsolutePath) => {
  const sized = context.owned.sizeOf(path);
  return sized === undefined ? 0 : bytesOf(sized);
};

export const claimAt = (context: ProjectContext, path: AbsolutePath) =>
  context.owned.claims.find(({ claim }) => claim.path === path)?.claim;

export const scannedHere = (context: ProjectContext, path: AbsolutePath) => {
  const claim = claimAt(context, path);
  return claim !== undefined && isScanned(claim);
};

// The project's rebuildable directories whose nearest folder is `root`, each
// with its node (its worktree's dependencies by tool, or build artifacts).
export const artifactsIn = (context: ProjectContext, root: AbsolutePath) => {
  const roots = context.owned.claims
    .map(({ claim }) => claim)
    .filter((claim) => claim.facet === Facet.Repo || claim.facet === Facet.Worktree)
    .map((claim) => claim.path);
  const rootOf = (path: AbsolutePath) =>
    roots.filter((one) => isAtOrUnder(path, one)).toSorted((a, b) => b.length - a.length)[0];
  return context.owned.claims
    .filter(({ claim }) => isRebuildable(claim.facet) && rootOf(claim.path) === root)
    .map(({ claim }) => ({
      path: claim.path,
      bytes: Bytes.make(grossOf(context, claim.path)),
      node: claim.node ?? null,
      dependencies: claim.facet === Facet.Dependencies,
    }));
};
