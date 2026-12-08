import { Effect } from "effect";
import { type ActionProposal, isDue } from "../../action.ts";
import type { Driver, OwnedView, OwnerGraph, SurveyContext } from "../../driver.ts";
import { verifyWith } from "../../effects.ts";
import { type ProjectContext, projectContext, scannedHere } from "./context.ts";
import { branchesOf, placed, projectNodes } from "./graph.ts";
import { branchOffers } from "./offers.ts";
import { discoverRepos } from "./discover.ts";
import { envAvailability, reposEnv, scopeOf } from "./env.ts";
import { executeRepos, optionsOf } from "./execute.ts";
import { repoProposals, worktreeProposals } from "./idle.ts";
import { mergedProposals } from "./merged.ts";
import { Kind, leftAlone, MERGED, Nodes, reposActions } from "./model.ts";
import { recheckRepos } from "./verify.ts";
import { identityOf } from "../manifest.ts";

// A worktree whose pull request was merged may also be idle: the merged
// removal, which says why, replaces the idle one.
const withoutIdleTwins = (proposals: ReadonlyArray<ActionProposal>) => {
  const removals = proposals.filter((one) => one.kind === Kind.RemoveWorktree);
  const merged = new Set(
    removals.filter((one) => one.id.endsWith(MERGED)).map((one) => one.targets[0]),
  );
  return proposals.filter(
    (one) =>
      one.kind !== Kind.RemoveWorktree || one.id.endsWith(MERGED) || !merged.has(one.targets[0]),
  );
};

// What is due wins over the same action offered (a merged branch's deletion).
const preferDue = (proposals: ReadonlyArray<ActionProposal>) => {
  const due = new Set(proposals.filter((one) => isDue(one)).map((one) => one.id));
  return proposals.filter((one) => isDue(one) || !due.has(one.id));
};

// The branches' layers: only for a main repository the scan found, over a
// run that looks at it whole.
const branchLayers = (context: ProjectContext) =>
  Effect.gen(function* () {
    const looked =
      scannedHere(context, context.main) &&
      context.covers(context.main) &&
      context.scope._tag !== "Worktree";
    const branches = looked ? yield* branchesOf(context) : [];
    return { branches, offers: yield* branchOffers(context, branches) };
  });

const graph = (owned: OwnedView, survey: SurveyContext) =>
  Effect.gen(function* () {
    const env = yield* reposEnv;
    const context = yield* projectContext(env, owned, survey);
    const listed = yield* env.git.worktrees(context.main).pipe(Effect.result);
    if (listed._tag === "Failure") {
      const repo = {
        id: Nodes.repo,
        parent: null,
        label: owned.owner.label,
        facts: { _tag: "Repo" },
      } as const;
      return {
        nodes: [repo],
        proposals: [leftAlone(owned.owner, context.main, listed.failure.message)],
      } satisfies OwnerGraph;
    }
    // Only a main repository the scan found gets its worktrees' steps.
    const worktrees = scannedHere(context, context.main)
      ? yield* worktreeProposals(context, listed.success).pipe(
          Effect.catchTag("CommandFailed", (error) =>
            Effect.succeed([leftAlone(owned.owner, context.main, error.message)]),
          ),
        )
      : [];
    const own = yield* repoProposals(context, listed.success);
    const merged = scannedHere(context, context.main) ? yield* mergedProposals(context) : [];
    const layers = yield* branchLayers(context);
    const nodes = yield* projectNodes(context, listed.success, layers.branches);
    const all = preferDue(withoutIdleTwins([...worktrees, ...own, ...merged, ...layers.offers]));
    return { nodes, proposals: placed(context, nodes, all) } satisfies OwnerGraph;
  });

const propose = (owned: OwnedView, survey: SurveyContext) =>
  Effect.map(graph(owned, survey), (made) => made.proposals);

export const reposDriver: Driver = {
  ...identityOf("repos"),
  platforms: ["darwin", "linux"],
  actions: reposActions,
  availability: envAvailability,
  discover: (survey) => reposEnv.pipe(Effect.flatMap((env) => discoverRepos(env, scopeOf(survey)))),
  propose,
  graph,
  verify: (action, context) => verifyWith(action, context, recheckRepos(action)),
  execute: (action, context) => executeRepos(action, optionsOf(context)),
};
