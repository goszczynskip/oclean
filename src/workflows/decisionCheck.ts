// Only a step decided for the Trash needs consent beyond its decision (b4be8a6).
// Laws: tests/oracles/machine.oracle.test.ts (M1–M4)
import { Result } from "effect";
import { canDiscard, type ConsentNeeded, traitsOf, transition } from "../domain/machine.ts";
import type { EpochSeconds } from "../domain/primitives.ts";
import { actionOf, type Approval, type Decision, type StepSpec } from "../domain/step.ts";

export interface Consent {
  readonly discardChanges: boolean;
  // The owner confirmed it removes something for good.
  readonly confirmed: boolean;
}

// The approval recorded for deciding a step of `spec` so, with what the owner said.
export const approvalFor = (
  spec: StepSpec,
  decision: Decision,
  consent: Consent,
  at: EpochSeconds,
): Approval => ({
  at,
  discardChanges:
    consent.discardChanges && decision === "Trash" && canDiscard(spec._tag, actionOf(spec)),
  decision,
  confirmDestructive: consent.confirmed && decision === "Trash",
});

// What the owner adds on the command line for what the machine needs.
const flagHint = (ref: string, needs: ConsentNeeded | undefined) => {
  if (needs === "discardChanges") return "; add --discard-changes to lose them";
  if (needs === "confirmDestructive") return `; add --confirm-destructive ${ref}`;
  return "";
};

// A step as the owner names it (s5, or an action's id) and what it does.
export interface Named {
  readonly ref: string;
  readonly spec: StepSpec;
}

// Deciding a step of `spec` so, from waiting for consent.
const deciding = (spec: StepSpec, decision: Decision, consent: Consent, at: EpochSeconds) => {
  const event = { _tag: "approve", approval: approvalFor(spec, decision, consent, at) } as const;
  return transition(spec._tag, { _tag: "Proposed" }, event, traitsOf(spec));
};

// Whether the step may be decided so from waiting for consent.
export const decidable = (spec: StepSpec, decision: Decision, consent: Consent, at: EpochSeconds) =>
  Result.isSuccess(deciding(spec, decision, consent, at));

// Why the step cannot be decided so from waiting for consent, or null.
export const decisionRefusal = (
  { ref, spec }: Named,
  decision: Decision,
  consent: Consent,
  at: EpochSeconds,
): string | null => {
  const moved = deciding(spec, decision, consent, at);
  if (Result.isSuccess(moved)) return null;
  const { message, needs } = moved.failure;
  return `${ref} cannot be decided ${decision}: ${message}${flagHint(ref, needs)}`;
};
