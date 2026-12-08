// No Node here.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { AbsolutePath } from "../domain/primitives.ts";
import { stateTags } from "../domain/machine.ts";
import { PrRef } from "../domain/step.ts";
import { ActionKind } from "../engine/ids.ts";

// One step cleaning up would take, in the CLI's words.
export const PrStep = Schema.Struct({
  kind: ActionKind,
  subject: AbsolutePath,
  description: Schema.String,
});
export type PrStep = typeof PrStep.Type;

export const MergedPr = Schema.Struct({
  directory: AbsolutePath,
  // Where the worktree's session goes once the worktree is removed.
  mainRepo: AbsolutePath,
  pr: PrRef,
  steps: Schema.Array(PrStep),
  fingerprint: Schema.String,
});
export type MergedPr = typeof MergedPr.Type;

export const MergedPrJson = Schema.NullOr(MergedPr);
export type MergedPrJson = typeof MergedPrJson.Type;

// Cleaned: every step done. Changed: the plan differs from the fingerprint,
// nothing was done, `preview` is the plan now (null when there is nothing to
// clean any more). Incomplete: some steps did not end done; each says why.
export const PrCleanOutcome = Schema.Literals(["Cleaned", "Changed", "Incomplete"]);
export type PrCleanOutcome = typeof PrCleanOutcome.Type;

export const PrCleanedJson = Schema.Struct({
  outcome: PrCleanOutcome,
  preview: Schema.NullOr(MergedPr),
  steps: Schema.Array(
    Schema.Struct({
      ...PrStep.fields,
      state: Schema.Literals(stateTags),
      reason: Schema.NullOr(Schema.String),
    }),
  ),
});
export type PrCleanedJson = typeof PrCleanedJson.Type;
