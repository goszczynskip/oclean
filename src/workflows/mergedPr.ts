// Cleaning is a new run in which exactly the previewed steps are decided for the Trash (the owner's
// click or answer is the consent for that plan): a plan whose fingerprint differs is refused and the
// run closed. What waits afterwards is closed too.
import { createHash } from "node:crypto";
import { Effect, Option, Schema } from "effect";
import type { MergedPr, PrCleanedJson, PrStep } from "../contract/pr.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import { isDestructiveSpec } from "../domain/safety.ts";
import type { PrRef, Step, StepSpec } from "../domain/step.ts";
import {
  Kind,
  LocalBranchFacts,
  REPOS,
  RemoteBranchFacts,
  WorktreeFacts,
} from "../engine/drivers/repos/model.ts";
import type { ActionKind } from "../engine/ids.ts";
import { describeSpec } from "../text/describe.ts";
import { applyNew } from "./apply.ts";
import { abortRun, continueRun } from "./consent.ts";
import { scan } from "./scan.ts";
import type { RunView } from "./views.ts";

// What cleaning reads of a repos step: the branch, remote and commit it acts
// on, and the pull request it is about.
interface Acts {
  readonly kind: ActionKind;
  readonly branch: string | null;
  readonly remote: string | null;
  readonly head: string | null;
  readonly mergedHead: string | null;
  readonly pr: PrRef | null;
  readonly mainRepo: AbsolutePath | null;
}

const decodeWorktree = Schema.decodeUnknownOption(WorktreeFacts);
const decodeLocal = Schema.decodeUnknownOption(LocalBranchFacts);
const decodeRemote = Schema.decodeUnknownOption(RemoteBranchFacts);

const NOTHING: Omit<Acts, "kind"> = {
  branch: null,
  remote: null,
  head: null,
  mergedHead: null,
  pr: null,
  mainRepo: null,
};

const worktreeActs = (facts: unknown): Omit<Acts, "kind"> =>
  Option.match(decodeWorktree(facts), {
    onNone: () => NOTHING,
    onSome: (worktree) => ({
      ...NOTHING,
      branch: worktree.branch,
      head: worktree.facts.head,
      mergedHead: worktree.mergedPr?.headRefOid ?? null,
      pr:
        worktree.mergedPr === null
          ? null
          : { number: worktree.mergedPr.number, url: worktree.mergedPr.url },
      mainRepo: worktree.mainRepo,
    }),
  });

interface BranchFacts {
  readonly branch: string;
  readonly remote: string | null;
  readonly head: string;
  readonly pr: PrRef | null;
}

const branchActs = (kind: ActionKind, facts: unknown): Omit<Acts, "kind"> => {
  const decoded: Option.Option<BranchFacts> =
    kind === Kind.DeleteLocalBranch
      ? Option.map(decodeLocal(facts), (local) => ({ ...local, remote: null }))
      : decodeRemote(facts);
  return Option.match(decoded, {
    onNone: () => NOTHING,
    onSome: (branch) => ({
      ...NOTHING,
      branch: branch.branch,
      remote: branch.remote,
      head: branch.head,
      pr: branch.pr === null ? null : { number: branch.pr.number, url: branch.pr.url },
    }),
  });
};

const actsOf = (spec: StepSpec): Acts | null => {
  if (spec.driver !== REPOS) return null;
  if (spec.kind === Kind.RemoveWorktree) return { kind: spec.kind, ...worktreeActs(spec.facts) };
  if (spec.kind === Kind.DeleteLocalBranch || spec.kind === Kind.DeleteRemoteBranch) {
    return { kind: spec.kind, ...branchActs(spec.kind, spec.facts) };
  }
  return null;
};

interface Planned {
  readonly subject: AbsolutePath;
  readonly spec: StepSpec;
}

interface Chosen<S extends Planned> {
  readonly step: S;
  readonly acts: Acts;
}

// The steps of `directory`'s merged pull request: its worktree's removal
// first, then the deletions of the branch that worktree had checked out.
const prSteps = <S extends Planned>(
  directory: AbsolutePath,
  steps: ReadonlyArray<S>,
): ReadonlyArray<Chosen<S>> => {
  const chosen = steps.flatMap((step) => {
    const acts = actsOf(step.spec);
    return acts === null || acts.pr === null ? [] : [{ step, acts }];
  });
  const removal = chosen.find(
    ({ step, acts }) => acts.kind === Kind.RemoveWorktree && step.subject === directory,
  );
  if (removal === undefined) return [];
  const branches = chosen.filter(
    ({ acts }) => acts.kind !== Kind.RemoveWorktree && acts.branch === removal.acts.branch,
  );
  return [removal, ...branches];
};

// What each step acts on: its kind, subject, branch, remote and commits.
const fingerprintOf = (steps: ReadonlyArray<Chosen<Planned>>) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        steps.map(({ step, acts }) => [
          acts.kind,
          step.subject,
          acts.branch,
          acts.remote,
          acts.head,
          acts.mergedHead,
          acts.pr?.number ?? null,
        ]),
      ),
    )
    .digest("hex")
    .slice(0, 16);

const prStepOf = ({ step, acts }: Chosen<Planned>): PrStep => ({
  kind: acts.kind,
  subject: step.subject,
  description: describeSpec(step.spec),
});

// The plan for `directory` among these steps; null without a merged pull
// request to clean up.
const planOf = (directory: AbsolutePath, steps: ReadonlyArray<Planned>): MergedPr | null => {
  const chosen = prSteps(directory, steps);
  const [removal] = chosen;
  if (removal === undefined || removal.acts.pr === null || removal.acts.mainRepo === null) {
    return null;
  }
  return {
    directory,
    mainRepo: removal.acts.mainRepo,
    pr: removal.acts.pr,
    steps: chosen.map((one) => prStepOf(one)),
    fingerprint: fingerprintOf(chosen),
  };
};

const worktree = (directory: AbsolutePath) => ({ _tag: "Worktree", path: directory }) as const;

export const mergedPr = (directory: AbsolutePath) =>
  Effect.map(scan(worktree(directory)), (view) => planOf(directory, view.planned));

// A run that still waits is closed without deciding: nothing more is
// removed, and a later run proposes it again.
const closeIfWaiting = (view: RunView) =>
  view.status === "AwaitingConsent" ? abortRun(view.run.id) : Effect.void;

const reasonOf = (step: Step): string | null => {
  const state = step.state;
  if (state._tag === "Failed") return state.error;
  if (state._tag === "Invalidated" || state._tag === "Held") return state.reason;
  return null;
};

const outcomeOf = (chosen: Chosen<Step>) => ({
  ...prStepOf(chosen),
  state: chosen.step.state._tag,
  reason: reasonOf(chosen.step),
});

export const cleanMergedPr = (directory: AbsolutePath, fingerprint: string) =>
  Effect.gen(function* () {
    const opened = yield* applyNew(worktree(directory), { _tag: "Quiet" });
    const fresh = planOf(directory, opened.steps);
    if (fresh?.fingerprint !== fingerprint) {
      yield* closeIfWaiting(opened);
      return { outcome: "Changed", preview: fresh, steps: [] } satisfies PrCleanedJson;
    }
    // The preview named each step; the owner's click confirms those that
    // remove something for good too (the branch on its remote).
    const chosen = prSteps(directory, opened.steps).map(({ step }) => step);
    const after = yield* continueRun(opened.run.id, {
      decide: chosen.map((step) => ({ no: step.no, decision: "Trash" })),
      undecide: [],
      discardChanges: false,
      confirmDestructive: chosen
        .filter((step) => isDestructiveSpec(step.spec))
        .map((step) => step.no),
      hold: false,
    });
    yield* closeIfWaiting(after);
    const steps = prSteps(directory, after.steps).map((one) => outcomeOf(one));
    const done = steps.every((step) => step.state === "Done");
    return {
      outcome: done ? "Cleaned" : "Incomplete",
      preview: fresh,
      steps,
    } satisfies PrCleanedJson;
  });
