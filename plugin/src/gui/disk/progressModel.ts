// The run's totals are the server part's.
import type { RunView, StepView } from "../../rpc.ts";
import type { StepperState } from "../ui/stepperModel.ts";
import { human } from "../words.ts";

// What keeps a step from acting now: "Xcode is running".
export type StepBlocker = NonNullable<StepView["blocker"]>;

export type ProgressStep = StepView;

export type ProgressRun = RunView;

export type RunTotals = RunView["totals"];

export type Phase =
  | "Waiting"
  | "Verifying"
  | "Removing"
  | "Done"
  | "Failed"
  | "Skipped"
  | "Blocked";

// The server part's phase; a step skipped by what is in its way is blocked.
export const phaseOf = (step: ProgressStep): Phase =>
  step.phase === "Skipped" && step.blocker !== null ? "Blocked" : step.phase;

const STEPPER: Record<Phase, StepperState> = {
  Waiting: "Pending",
  Verifying: "Running",
  Removing: "Running",
  Done: "Done",
  Failed: "Failed",
  Skipped: "Skipped",
  Blocked: "Blocked",
};

export const stepperStateOf = (phase: Phase): StepperState => STEPPER[phase];

export const isEnded = (phase: Phase) =>
  phase === "Done" || phase === "Failed" || phase === "Skipped" || phase === "Blocked";

// What a done step freed: the server part's count, else what it was planned
// to free.
export const freedBy = (step: ProgressStep) => step.freed ?? step.frees;

export const reasonOf = (step: ProgressStep): string => {
  if (step.detail !== null) return step.detail;
  if (step.blocker !== null) return step.blocker.label;
  if (step.state === "Withdrawn") return "kept, or put off to a later run";
  return step.error ?? "changed since it was planned";
};

export const stepDetail = (step: ProgressStep, phase: Phase): string => {
  if (phase === "Done") return `freed ${human(freedBy(step))}`;
  if (phase === "Failed" || phase === "Skipped" || phase === "Blocked") return reasonOf(step);
  if (phase === "Verifying") return "verifying…";
  if (phase === "Removing") return "removing…";
  return step.frees > 0 ? `waiting · ${human(step.frees)}` : "waiting";
};

// The steps the owner chose for this cleaning, in the run's order.
export const chosenSteps = (run: ProgressRun, selected: ReadonlySet<string>) =>
  run.steps.filter((step) => selected.has(step.ref));

export interface Phased {
  readonly step: ProgressStep;
  readonly phase: Phase;
}

export const phasedSteps = (
  run: ProgressRun,
  selected: ReadonlySet<string>,
): ReadonlyArray<Phased> =>
  chosenSteps(run, selected).map((step) => ({ step, phase: phaseOf(step) }));

// The run's totals counted from its steps; a blocked step is skipped.
export const countTotals = (steps: ReadonlyArray<Phased>): RunTotals => {
  const count = (...phases: ReadonlyArray<Phase>) =>
    steps.filter((entry) => phases.includes(entry.phase)).length;
  return {
    freed: steps
      .filter((entry) => entry.phase === "Done")
      .reduce((sum, entry) => sum + freedBy(entry.step), 0),
    done: count("Done"),
    skipped: count("Skipped", "Blocked"),
    failed: count("Failed"),
    waiting: count("Waiting", "Verifying", "Removing"),
  };
};

// "12 of 14 done · 2 skipped · 1 failed".
export const totalsWords = (totals: RunTotals): string => {
  const all = totals.done + totals.skipped + totals.failed + totals.waiting;
  const parts = [`${totals.done} of ${all} done`];
  if (totals.skipped > 0) parts.push(`${totals.skipped} skipped`);
  if (totals.failed > 0) parts.push(`${totals.failed} failed`);
  return parts.join(" · ");
};

// Steps of the run the owner left out of it; the next run proposes them again.
export const putOffOf = (run: ProgressRun, selected: ReadonlySet<string>) =>
  run.steps.filter((step) => !selected.has(step.ref) && step.state === "Withdrawn").length;
