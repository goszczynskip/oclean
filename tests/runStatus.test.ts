// A run's status is projected from its steps; each row is one situation.
import assert from "node:assert/strict";
import { test } from "vitest";
import { type RunStatus, runStatus, type StepView } from "../src/domain/runStatus.ts";

const v = (state: StepView["state"], withdrawnAs?: "Kept" | "Aborted"): StepView =>
  withdrawnAs === undefined ? { state } : { state, withdrawnAs };

const cases: ReadonlyArray<{
  readonly name: string;
  readonly steps: ReadonlyArray<StepView>;
  readonly isLatest: boolean;
  readonly lockHeld: boolean;
  readonly status: RunStatus;
}> = [
  { name: "no steps at all", steps: [], isLatest: true, lockHeld: false, status: "Completed" },
  {
    name: "all done",
    steps: [v("Done"), v("Failed"), v("Invalidated")],
    isLatest: true,
    lockHeld: false,
    status: "Completed",
  },
  {
    name: "a step runs and the lock is held",
    steps: [v("Done"), v("Executing")],
    isLatest: true,
    lockHeld: true,
    status: "Running",
  },
  {
    name: "a step was running when its process died",
    steps: [v("Executing")],
    isLatest: true,
    lockHeld: false,
    status: "Interrupted",
  },
  {
    name: "a step never started and nobody runs",
    steps: [v("Pending")],
    isLatest: false,
    lockHeld: false,
    status: "Interrupted",
  },
  {
    name: "the newest run waits for consent",
    steps: [v("Done"), v("Proposed")],
    isLatest: true,
    lockHeld: false,
    status: "AwaitingConsent",
  },
  {
    name: "an approved step not yet run still waits",
    steps: [v("Approved")],
    isLatest: true,
    lockHeld: false,
    status: "AwaitingConsent",
  },
  {
    name: "an older run that waited is superseded",
    steps: [v("Proposed")],
    isLatest: false,
    lockHeld: false,
    status: "Superseded",
  },
  {
    name: "an older run whose waiting steps a newer run took over stays superseded",
    steps: [v("Done"), { state: "Invalidated", superseded: true }],
    isLatest: false,
    lockHeld: false,
    status: "Superseded",
  },
  {
    name: "steps invalidated for other reasons complete an older run",
    steps: [v("Done"), { state: "Invalidated", superseded: false }],
    isLatest: false,
    lockHeld: false,
    status: "Completed",
  },
  {
    name: "the owner aborted",
    steps: [v("Done"), v("Withdrawn", "Aborted")],
    isLatest: true,
    lockHeld: false,
    status: "Aborted",
  },
  {
    name: "kept steps do not make a run aborted",
    steps: [v("Withdrawn", "Kept")],
    isLatest: true,
    lockHeld: false,
    status: "Completed",
  },
];

for (const { name, steps, isLatest, lockHeld, status } of cases) {
  test(`${name}: ${status}`, () => {
    assert.equal(runStatus(steps, { isLatest, lockHeld }), status);
  });
}
