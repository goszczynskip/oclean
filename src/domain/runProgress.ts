// Derived from a run's steps, never stored.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { driverLabelOf } from "../engine/categories.ts";
import { UNDER_WAY } from "./machine.ts";
import { NonNegativeInt } from "./primitives.ts";
import type { StateTag, Step } from "./step.ts";

export const Phase = Schema.Literals([
  "Waiting",
  "Verifying",
  "Removing",
  "Done",
  "Skipped",
  "Failed",
]);
export type Phase = typeof Phase.Type;

const PHASES: Readonly<Record<StateTag, Phase>> = {
  Pending: "Waiting",
  Proposed: "Waiting",
  Approved: "Waiting",
  Held: "Waiting",
  Verifying: "Verifying",
  Executing: "Removing",
  Done: "Done",
  Failed: "Failed",
  Invalidated: "Skipped",
  Withdrawn: "Skipped",
};

export const phaseOf = (step: Step): Phase => PHASES[step.state._tag];

export const RunTotals = Schema.Struct({
  freed: NonNegativeInt,
  done: NonNegativeInt,
  skipped: NonNegativeInt,
  failed: NonNegativeInt,
  waiting: NonNegativeInt,
});
export type RunTotals = typeof RunTotals.Type;

// A driver's steps together, as the window names it: acting now, waiting on
// the owner's answer (an ask), waiting for their turn, or finished (done,
// some failed and some done, failed, or skipped as a whole).
export const GroupState = Schema.Literals([
  "Running",
  "Blocked",
  "Waiting",
  "Done",
  "PartlyFailed",
  "Failed",
  "Skipped",
]);
export type GroupState = typeof GroupState.Type;

export const DriverGroup = Schema.Struct({
  driver: Schema.String,
  driverLabel: Schema.String,
  state: GroupState,
  done: NonNegativeInt,
  total: NonNegativeInt,
  freed: NonNegativeInt,
});
export type DriverGroup = typeof DriverGroup.Type;

export const RunProgress = Schema.Struct({
  totals: RunTotals,
  groups: Schema.Array(DriverGroup),
  acting: Schema.Boolean,
  paused: Schema.Boolean,
  resumable: Schema.Boolean,
});
export type RunProgress = typeof RunProgress.Type;

const freedOf = (step: Step) =>
  step.state._tag === "Done" ? (step.state.outcome.freed?.bytes ?? 0) : 0;

const isDecidedForTrash = (step: Step) =>
  step.state._tag === "Approved" && step.state.approval.decision === "Trash";

const isUnderWay = (step: Step) => UNDER_WAY.includes(step.state._tag);

export const totalsOf = (steps: ReadonlyArray<Step>): RunTotals => {
  const inPhase = (phase: Phase) => steps.filter((step) => phaseOf(step) === phase).length;
  return {
    freed: steps.reduce((sum, step) => sum + freedOf(step), 0),
    done: inPhase("Done"),
    skipped: inPhase("Skipped"),
    failed: inPhase("Failed"),
    waiting: steps.length - inPhase("Done") - inPhase("Skipped") - inPhase("Failed"),
  };
};

const driverOf = (step: Step) => step.spec.driver;

const groupState = (steps: ReadonlyArray<Step>, asked: ReadonlySet<number>): GroupState => {
  const phases = new Set(steps.map((step) => phaseOf(step)));
  if (phases.has("Verifying") || phases.has("Removing")) return "Running";
  if (steps.some((step) => step.state._tag === "Held" || asked.has(step.no))) return "Blocked";
  if (phases.has("Waiting")) return "Waiting";
  if (phases.has("Failed")) return phases.has("Done") ? "PartlyFailed" : "Failed";
  return phases.has("Done") ? "Done" : "Skipped";
};

// One group per driver, in the order the run reaches them; a step of an older
// kind goes with the others of its kind under "older".
export const groupsOf = (
  steps: ReadonlyArray<Step>,
  asked: ReadonlySet<number>,
): ReadonlyArray<DriverGroup> => {
  const drivers = [...new Set(steps.map((step) => driverOf(step) ?? "older"))];
  return drivers.map((driver) => {
    const own = steps.filter((step) => (driverOf(step) ?? "older") === driver);
    return {
      driver,
      driverLabel: driver === "older" ? "Older steps" : driverLabelOf(driver),
      state: groupState(own, asked),
      done: own.filter((step) => phaseOf(step) === "Done").length,
      total: own.length,
      freed: own.reduce((sum, step) => sum + freedOf(step), 0),
    };
  });
};

export interface ProgressContext {
  readonly lockHeld: boolean;
  readonly isLatest: boolean;
  readonly paused: boolean;
  // The steps a question of the run holds (its asks).
  readonly asked: ReadonlySet<number>;
}

export const progressOf = (steps: ReadonlyArray<Step>, context: ProgressContext): RunProgress => {
  const decided = steps.some((step) => isDecidedForTrash(step));
  return {
    totals: totalsOf(steps),
    groups: groupsOf(steps, context.asked),
    acting: context.lockHeld && (decided || steps.some((step) => isUnderWay(step))),
    paused: context.paused,
    resumable: !context.lockHeld && context.isLatest && decided,
  };
};
