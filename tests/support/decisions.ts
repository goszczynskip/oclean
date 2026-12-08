// What the owner sends with `apply --continue`: a decision for each step,
// nothing taken back, nothing confirmed lost, acted on at once unless `more`
// says otherwise.
import type { StepNo } from "../../src/domain/primitives.ts";
import type { Decision } from "../../src/domain/step.ts";
import type { Decisions } from "../../src/workflows/consent.ts";

export const decisions = (
  decide: Decisions["decide"],
  more: Partial<Decisions> = {},
): Decisions => ({
  decide,
  undecide: [],
  discardChanges: false,
  hold: false,
  ...more,
});

// The same decision for every one of `steps`.
export const deciding = (
  steps: ReadonlyArray<{ readonly no: StepNo }>,
  decision: Decision,
  more: Partial<Decisions> = {},
) =>
  decisions(
    steps.map((step) => ({ no: step.no, decision })),
    more,
  );
