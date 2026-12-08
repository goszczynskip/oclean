// Every decision is checked before any is recorded, so a refused command records nothing.
// Laws: tests/oracles/runs.oracle.test.ts (D1, M5: abort)
import { Effect, Result } from "effect";
import { Refused } from "../errors.ts";
import { nowSeconds } from "../system/clock.ts";
import { recover } from "../run/drive.ts";
import { Lock } from "../system/Lock.ts";
import { Store } from "../store/Store.ts";
import { type EpochSeconds, type RunId, type StepNo, stepRef } from "../domain/primitives.ts";
import type { Decision, Step } from "../domain/step.ts";
import { approvalFor, type Consent, decisionRefusal } from "./decisionCheck.ts";
import { exclusiveChoice } from "../engine/modes.ts";
import { fromStep } from "../engine/stepBridge.ts";
import { awaitingConsent, requireOpen, viewRun } from "./views.ts";
import { actOnDecided } from "./act.ts";

const refuse = (message: string) => Effect.fail(new Refused({ message }));

// Why `step` cannot be decided so, or null; a step decided before is judged
// as if its decision were taken back first.
const approvalRefusal = (
  step: Step,
  decision: Decision,
  consent: Consent,
  at: EpochSeconds,
): string | null => {
  const state = step.state._tag;
  if (state !== "Proposed" && state !== "Approved") {
    return `${stepRef(step.no)} is ${state}, not awaiting consent`;
  }
  return decisionRefusal({ ref: stepRef(step.no), spec: step.spec }, decision, consent, at);
};

export interface Decisions {
  // What the owner decided for each step; a step decided before may change.
  readonly decide: ReadonlyArray<{ readonly no: StepNo; readonly decision: Decision }>;
  // Decisions to take back, for steps that have not been acted on.
  readonly undecide: ReadonlyArray<StepNo>;
  readonly discardChanges: boolean;
  // The steps the owner confirmed remove something for good (Destructive):
  // only these of them may be decided for the Trash.
  readonly confirmDestructive?: ReadonlyArray<StepNo>;
  // Record the decisions, act on none of them yet.
  readonly hold: boolean;
}

const checkUndecide = (steps: ReadonlyArray<Step>, no: StepNo): Effect.Effect<Step, Refused> => {
  const step = steps.find((candidate) => candidate.no === no);
  if (step === undefined) return refuse(`this run has no step ${stepRef(no)}`);
  if (step.state._tag !== "Approved")
    return refuse(`${stepRef(no)} is ${step.state._tag}, not decided`);
  return Effect.succeed(step);
};

const distinct = (deciding: ReadonlyArray<StepNo>, undeciding: ReadonlyArray<StepNo>) =>
  deciding.some((no) => undeciding.includes(no))
    ? refuse("a step cannot be decided and undecided at once")
    : Effect.void;

// Records one decision; a different earlier one is taken back first.
const decideStep = (step: Step, decision: Decision, consent: Consent) =>
  Effect.gen(function* () {
    const store = yield* Store;
    if (step.state._tag === "Approved" && step.state.approval.decision === decision) return step;
    const open =
      step.state._tag === "Approved" ? yield* store.move(step, { _tag: "revoke" }) : step;
    const approval = approvalFor(step.spec, decision, consent, yield* nowSeconds);
    return yield* store.move(open, { _tag: "approve", approval });
  });

// The driver steps the run would act on after these decisions: those already
// decided for the Trash and not taken back, and those decided now.
const trashedAfter = (
  steps: ReadonlyArray<Step>,
  decided: ReadonlyArray<{ readonly step: Step; readonly decision: Decision }>,
  undecided: ReadonlyArray<StepNo>,
) => {
  const now = new Map(decided.map(({ step, decision }) => [step.no, decision]));
  return steps.filter((step) => {
    const decision =
      now.get(step.no) ??
      (step.state._tag === "Approved" && !undecided.includes(step.no)
        ? step.state.approval.decision
        : null);
    return decision === "Trash";
  });
};

// A Deeper action and the Default it replaces are alternatives: the owner
// chooses one of them, never both (engine/modes.ts).
const checkAlternatives = (chosen: ReadonlyArray<Step>) => {
  const driven = chosen.map((step) => ({ item: step.no, proposal: fromStep(step.spec) }));
  const [pair] = exclusiveChoice(driven);
  return pair === undefined
    ? Effect.void
    : refuse(`steps ${stepRef(pair[0])} and ${stepRef(pair[1])} are alternatives: choose one`);
};

// A confirmation names a step decided for the Trash in the same command.
const unknownConfirmations = (
  decisions: Omit<Decisions, "hold">,
  latest: ReadonlyMap<StepNo, Decision>,
) => {
  const stray = (decisions.confirmDestructive ?? []).find((no) => latest.get(no) !== "Trash");
  return stray === undefined
    ? Effect.void
    : refuse(
        `--confirm-destructive ${stepRef(stray)} needs ${stepRef(stray)} decided for the Trash`,
      );
};

interface Checked {
  readonly step: Step;
  readonly decision: Decision;
  readonly consent: Consent;
}

// One decision, checked: what to record, or why it is refused.
const checkDecision =
  (steps: ReadonlyArray<Step>, at: EpochSeconds) =>
  (no: StepNo, decision: Decision, consent: Consent): Result.Result<Checked, string> => {
    const step = steps.find((candidate) => candidate.no === no);
    if (step === undefined) return Result.fail(`this run has no step ${stepRef(no)}`);
    const refusal = approvalRefusal(step, decision, consent, at);
    return refusal === null ? Result.succeed({ step, decision, consent }) : Result.fail(refusal);
  };

// Every decision is checked; the refusals, all of them in step order, refuse
// the command.
const checkDecisions = (
  steps: ReadonlyArray<Step>,
  latest: ReadonlyMap<StepNo, Decision>,
  consentOf: (no: StepNo, decision: Decision) => Consent,
) =>
  Effect.gen(function* () {
    const check = checkDecision(steps, yield* nowSeconds);
    const checked = [...latest.entries()]
      .toSorted(([a], [b]) => a - b)
      .map(([no, decision]) => check(no, decision, consentOf(no, decision)));
    const refusals = checked.flatMap((entry) => (Result.isFailure(entry) ? [entry.failure] : []));
    if (refusals.length > 0) return yield* refuse(refusals.join("\n"));
    return checked.flatMap((entry) => (Result.isSuccess(entry) ? [entry.success] : []));
  });

// Records the decisions on the run's steps once every one of them is checked;
// a refused one records none.
export const recordDecisions = (runId: RunId, decisions: Omit<Decisions, "hold">) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const steps = yield* store.steps(runId);
    // A step named twice keeps the last decision.
    const latest = new Map(decisions.decide.map((entry) => [entry.no, entry.decision]));
    const undeciding = [...new Set(decisions.undecide)];
    yield* distinct([...latest.keys()], undeciding);
    // Every decision is checked before any is recorded.
    const consentOf = (no: StepNo, decision: Decision): Consent => ({
      discardChanges: decisions.discardChanges && decision === "Trash",
      confirmed: decision === "Trash" && (decisions.confirmDestructive ?? []).includes(no),
    });
    yield* unknownConfirmations(decisions, latest);
    const toDecide = yield* checkDecisions(steps, latest, consentOf);
    const toUndecide = yield* Effect.forEach(undeciding, (no) => checkUndecide(steps, no));
    yield* checkAlternatives(trashedAfter(steps, toDecide, undeciding));
    yield* Effect.forEach(toUndecide, (step) => store.move(step, { _tag: "revoke" }), {
      discard: true,
    });
    yield* Effect.forEach(
      toDecide,
      ({ step, decision, consent }) => decideStep(step, decision, consent),
      { discard: true },
    );
  });

// Records the owner's decisions on the open run, then, unless held, acts on
// every decided step: these and any decided earlier. Undecided steps wait.
export const continueRun = (runId: RunId, decisions: Decisions) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* (yield* Lock).acquire;
      yield* recover;
      yield* requireOpen(runId);
      yield* recordDecisions(runId, decisions);
      if (decisions.hold) return yield* viewRun(runId);
      // Continuing a paused run resumes it.
      yield* (yield* Store).setPaused(runId, false);
      return yield* actOnDecided(runId);
    }),
  );

export const abortRun = (runId: RunId) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* (yield* Lock).acquire;
      yield* recover;
      yield* requireOpen(runId);
      const store = yield* Store;
      const at = yield* nowSeconds;
      const open = awaitingConsent(yield* store.steps(runId));
      yield* Effect.forEach(
        open,
        (step) => store.move(step, { _tag: "withdraw", at, reason: "Aborted" }),
        { discard: true },
      );
      return yield* viewRun(runId);
    }),
  );
