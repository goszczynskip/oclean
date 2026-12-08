// A branch with commits only here is lost, and a remote branch is deleted for everyone: both
// Destructive, so the owner confirms either.
import { Effect } from "effect";
import { branchKey } from "../../../domain/keepTarget.ts";
import { isKeyHeld } from "../../../domain/records.ts";
import type { ActionProposal } from "../../action.ts";
import { deleteLocalBranch, deleteRemoteBranch } from "./actions.ts";
import type { ProjectContext } from "./context.ts";
import type { BranchInfo } from "./graph.ts";

interface Spared {
  readonly defaults: ReadonlySet<string>;
  readonly spared: ReadonlySet<string>;
}

const sparedOf = (context: ProjectContext) =>
  Effect.gen(function* () {
    const { branches } = context.env;
    const defaults = new Set(yield* branches.defaults(context.main));
    const checkedOut = yield* branches.checkedOut(context.main);
    const stashed = yield* branches.stashed(context.main);
    return {
      defaults,
      spared: new Set([...defaults, ...stashed, ...(checkedOut === null ? [] : [checkedOut])]),
    } satisfies Spared;
  });

const offersFor = (
  context: ProjectContext,
  around: Spared,
  branch: BranchInfo,
): ReadonlyArray<ActionProposal> => {
  const { owner } = context.owned;
  if (isKeyHeld(context.holds, "Branch", branchKey(context.main, branch.name))) return [];
  const local = around.spared.has(branch.name)
    ? []
    : [
        deleteLocalBranch(
          owner,
          context.main,
          { branch: branch.name, head: branch.head, pr: null },
          { pushed: branch.pushed, inDefault: branch.inDefault },
        ),
      ];
  const tracking = branch.tracking;
  const remote =
    tracking === null || tracking.head === null || around.defaults.has(tracking.branch)
      ? []
      : [
          deleteRemoteBranch(
            owner,
            context.main,
            { remote: tracking.remote, branch: tracking.branch, head: tracking.head, pr: null },
            false,
          ),
        ];
  return [...local, ...remote];
};

export const branchOffers = (context: ProjectContext, branches: ReadonlyArray<BranchInfo>) =>
  Effect.gen(function* () {
    if (branches.length === 0) return [];
    const around = yield* sparedOf(context);
    return branches.flatMap((branch) => offersFor(context, around, branch));
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<ActionProposal> => []));
