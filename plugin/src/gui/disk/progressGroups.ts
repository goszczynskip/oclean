import type { StepperItem, StepperState } from "../ui/stepperModel.ts";
import { LABELS } from "../diskModel.ts";
import { human } from "../words.ts";
import {
  countTotals,
  isEnded,
  type Phased,
  phasedSteps,
  type ProgressRun,
  type ProgressStep,
  type RunTotals,
  type StepBlocker,
  stepDetail,
  stepperStateOf,
} from "./progressModel.ts";

export type GroupState =
  | "Waiting"
  | "Running"
  | "Done"
  | "PartlyFailed"
  | "Failed"
  | "Blocked"
  | "Skipped";

// A blocker of some of a group's steps, and how many it kept from acting.
export interface GroupBlocker {
  readonly blocker: StepBlocker;
  readonly steps: number;
}

export interface ProgressGroup {
  readonly key: string;
  readonly label: string;
  readonly steps: ReadonlyArray<Phased>;
  readonly state: GroupState;
  readonly totals: RunTotals;
  readonly blockers: ReadonlyArray<GroupBlocker>;
}

const keyOf = (step: ProgressStep) => step.driver ?? step.category;

const labelOf = (step: ProgressStep) => {
  if (step.driverLabel !== undefined && step.driverLabel !== null) return step.driverLabel;
  if (step.driver !== undefined && step.driver !== null) return step.driver;
  return LABELS[step.category];
};

const endedState = (totals: RunTotals, blocked: number): GroupState => {
  if (blocked > 0) return "Blocked";
  if (totals.failed > 0) return totals.done > 0 ? "PartlyFailed" : "Failed";
  return totals.done > 0 ? "Done" : "Skipped";
};

// The group's state from its steps' phases.
export const groupStateOf = (steps: ReadonlyArray<Phased>): GroupState => {
  const ended = steps.filter((entry) => isEnded(entry.phase)).length;
  if (ended === 0 && steps.every((entry) => entry.phase === "Waiting")) return "Waiting";
  if (ended < steps.length) return "Running";
  const blocked = steps.filter((entry) => entry.phase === "Blocked").length;
  return endedState(countTotals(steps), blocked);
};

// The blockers among a group's steps, each once, in the order first met.
export const blockersOf = (steps: ReadonlyArray<Phased>): ReadonlyArray<GroupBlocker> => {
  const found = new Map<string, GroupBlocker>();
  for (const { step, phase } of steps) {
    const blocker = step.blocker ?? null;
    if (phase !== "Blocked" || blocker === null) continue;
    const seen = found.get(blocker.id);
    found.set(blocker.id, { blocker, steps: (seen?.steps ?? 0) + 1 });
  }
  return [...found.values()];
};

const groupOf = (key: string, steps: ReadonlyArray<Phased>): ProgressGroup => ({
  key,
  label: steps[0] === undefined ? key : labelOf(steps[0].step),
  steps,
  state: groupStateOf(steps),
  totals: countTotals(steps),
  blockers: blockersOf(steps),
});

// The chosen steps by group, the groups in the order the run reaches them.
export const progressGroups = (
  run: ProgressRun,
  selected: ReadonlySet<string>,
): ReadonlyArray<ProgressGroup> => {
  const byKey = new Map<string, Array<Phased>>();
  for (const entry of phasedSteps(run, selected)) {
    const key = keyOf(entry.step);
    const steps = byKey.get(key) ?? [];
    steps.push(entry);
    byKey.set(key, steps);
  }
  return [...byKey].map(([key, steps]) => groupOf(key, steps));
};

const STEPPER: Record<GroupState, StepperState> = {
  Waiting: "Pending",
  Running: "Running",
  Done: "Done",
  PartlyFailed: "Failed",
  Failed: "Failed",
  Blocked: "Blocked",
  Skipped: "Skipped",
};

// A group shows its steps by itself while it runs, failed or is blocked.
export const opensBy = (state: GroupState) =>
  state === "Running" || state === "PartlyFailed" || state === "Failed" || state === "Blocked";

const planned = (steps: ReadonlyArray<Phased>) =>
  steps.reduce((sum, entry) => sum + entry.step.frees, 0);

// "12 of 14 done, 2 skipped · freed 3.2 GB"; before it starts, what waits.
export const groupDetail = (group: ProgressGroup): string => {
  const { totals, steps } = group;
  if (group.state === "Waiting") return `${steps.length} waiting · ~${human(planned(steps))}`;
  const blocked = group.blockers.reduce((sum, entry) => sum + entry.steps, 0);
  const parts = [`${totals.done} of ${steps.length} done`];
  const skipped = totals.skipped - blocked;
  if (skipped > 0) parts.push(`${skipped} skipped`);
  if (blocked > 0) parts.push(`${blocked} blocked`);
  if (totals.failed > 0) parts.push(`${totals.failed} failed`);
  const counts = parts.join(", ");
  return totals.freed > 0 ? `${counts} · freed ${human(totals.freed)}` : counts;
};

const stepItem = ({ step, phase }: Phased): StepperItem => ({
  id: step.ref,
  label: step.description,
  state: stepperStateOf(phase),
  detail: stepDetail(step, phase),
  children: [],
});

// One stepper row per group, made of its steps.
export const groupItems = (groups: ReadonlyArray<ProgressGroup>): ReadonlyArray<StepperItem> =>
  groups.map((group) => ({
    id: group.key,
    label: group.label,
    state: STEPPER[group.state],
    detail: groupDetail(group),
    children: group.steps.map((entry) => stepItem(entry)),
    open: opensBy(group.state),
  }));
