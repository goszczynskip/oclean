// Derived from the steps, whether the run is the newest, and the lock; never stored.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { AWAITING_OWNER, UNDER_WAY } from "./machine.ts";
import { type RunId, runRef } from "./primitives.ts";
import type { StateTag } from "./step.ts";

export const RunStatus = Schema.Literals([
  "Running",
  "Interrupted",
  "AwaitingConsent",
  "Superseded",
  "Aborted",
  "Completed",
]);
export type RunStatus = typeof RunStatus.Type;

export interface RunContext {
  readonly isLatest: boolean;
  readonly lockHeld: boolean;
}

export interface StepView {
  readonly state: StateTag;
  readonly withdrawnAs?: "Kept" | "Aborted" | "Postponed";
  // Invalidated as a newer run of the same scope took over.
  readonly superseded?: boolean;
}

// A newer run of the same scope invalidates the older runs' waiting steps with
// this reason: a decision given on an older plan never acts on a newer one.
const SUPERSEDED_BY = "superseded by ";

export const supersededReason = (newer: RunId) => `${SUPERSEDED_BY}${runRef(newer)}`;

export const isSupersededReason = (reason: string) => reason.startsWith(SUPERSEDED_BY);

const any = (steps: ReadonlyArray<StepView>, states: ReadonlyArray<StateTag>) =>
  steps.some((step) => states.includes(step.state));

export const runStatus = (steps: ReadonlyArray<StepView>, context: RunContext): RunStatus => {
  if (any(steps, UNDER_WAY)) {
    return context.lockHeld ? "Running" : "Interrupted";
  }
  if (any(steps, AWAITING_OWNER)) {
    return context.isLatest ? "AwaitingConsent" : "Superseded";
  }
  if (!context.isLatest && steps.some((step) => step.superseded === true)) {
    return "Superseded";
  }
  if (steps.some((step) => step.withdrawnAs === "Aborted")) {
    return "Aborted";
  }
  return "Completed";
};
