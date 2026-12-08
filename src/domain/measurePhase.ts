// One JSON line each on stderr (`measure --progress`); phases run side by side, so several may be
// started at once. The plugin decodes these lines (src/contract/measure.ts ProgressLine).
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { NonNegativeInt } from "./primitives.ts";

export const PhaseId = Schema.Literals([
  // The startup volume and its other volumes.
  "volume",
  // The engine's drivers: discover, the one walk, proposals.
  "survey",
]);
export type PhaseId = typeof PhaseId.Type;

// Done: it measured. Failed: its tool or the store failed it. Skipped: its
// tool is not there, so it measured nothing.
export const PhaseStatus = Schema.Literals(["Done", "Failed", "Skipped"]);
export type PhaseStatus = typeof PhaseStatus.Type;

export const PlannedPhase = Schema.Struct({
  id: PhaseId,
  label: Schema.String,
  // The program the phase runs besides this one (docker, simctl).
  tool: Schema.NullOr(Schema.String),
  // Why it will measure nothing; null when it runs.
  skipped: Schema.NullOr(Schema.String),
});
export type PlannedPhase = typeof PlannedPhase.Type;

// Times are epoch milliseconds.
export const MeasureEvent = Schema.Union([
  Schema.TaggedStruct("Plan", { phases: Schema.Array(PlannedPhase) }),
  Schema.TaggedStruct("Started", { id: PhaseId, at: NonNegativeInt }),
  Schema.TaggedStruct("Finished", {
    id: PhaseId,
    at: NonNegativeInt,
    durationMs: NonNegativeInt,
    status: PhaseStatus,
    // Short: what it found ("32.9 GB"), or why it failed or was skipped.
    summary: Schema.NullOr(Schema.String),
  }),
]);
export type MeasureEvent = typeof MeasureEvent.Type;

// How long a phase of a measurement took, kept with the measurement so the
// next one can tell how long each phase is likely to take.
export const PhaseTiming = Schema.Struct({
  id: PhaseId,
  durationMs: NonNegativeInt,
  status: PhaseStatus,
});
export type PhaseTiming = typeof PhaseTiming.Type;
