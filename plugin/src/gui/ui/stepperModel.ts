// Items need not finish in order: measuring's phases run side by side.
import type { IconName } from "@opencode/plugin/gui";

// Blocked: it ended skipped because something else is in the way (an app
// running, a simulator booted), so it can be retried once that is gone.
export type StepperState = "Pending" | "Running" | "Done" | "Failed" | "Skipped" | "Blocked";

export interface StepperItem {
  readonly id: string;
  readonly label: string;
  readonly state: StepperState;
  // Right-aligned: a duration, a size, a summary or why it failed or was skipped.
  readonly detail: string | null;
  // What the row is made of, shown when it is expanded.
  readonly children: ReadonlyArray<StepperItem>;
  // Whether a row made of items shows them until the owner toggles it;
  // absent: closed.
  readonly open?: boolean;
}

export type Tone = "muted" | "base" | "success" | "danger" | "warning";

export interface StepperRow extends StepperItem {
  // The icon in place of the dot; null for a dot (hollow when pending,
  // pulsing when running).
  readonly icon: IconName | null;
  readonly tone: Tone;
  // The connector from this row down to the next one is filled: both ended.
  readonly filled: boolean;
  readonly last: boolean;
}

const ICONS: Record<StepperState, IconName | null> = {
  Pending: null,
  Running: null,
  Done: "check-small",
  Failed: "circle-x",
  Skipped: "dash",
  Blocked: "warning",
};

const TONES: Record<StepperState, Tone> = {
  Pending: "muted",
  Running: "base",
  Done: "success",
  Failed: "danger",
  Skipped: "muted",
  Blocked: "warning",
};

export const isFinished = (state: StepperState) =>
  state === "Done" || state === "Failed" || state === "Skipped" || state === "Blocked";

const finishedAt = (items: ReadonlyArray<StepperItem>, index: number) => {
  const item = items[index];
  return item !== undefined && isFinished(item.state);
};

export const stepperRows = (items: ReadonlyArray<StepperItem>): ReadonlyArray<StepperRow> =>
  items.map((item, index) => ({
    ...item,
    icon: ICONS[item.state],
    tone: TONES[item.state],
    filled: finishedAt(items, index) && finishedAt(items, index + 1),
    last: index === items.length - 1,
  }));

// The state of a row made of several: running while any runs; once all are
// finished, failed if any failed, done if any was done, else blocked if any
// was, else skipped; pending before any started.
export const combinedState = (states: ReadonlyArray<StepperState>): StepperState => {
  if (states.some((state) => state === "Running")) return "Running";
  if (states.length === 0 || !states.every((state) => isFinished(state))) {
    return states.some((state) => isFinished(state)) ? "Running" : "Pending";
  }
  if (states.some((state) => state === "Failed")) return "Failed";
  if (states.some((state) => state === "Done")) return "Done";
  return states.some((state) => state === "Blocked") ? "Blocked" : "Skipped";
};
