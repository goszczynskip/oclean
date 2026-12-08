// The window imports these: no Node.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";

// What runs on a schedule: the daily run, or measuring the disk (read-only,
// opt-in). Each is an automation the owner switches on, at a time (HH:MM).
export const ScheduleKind = Schema.Literals(["Run", "Measure"]);
export type ScheduleKind = typeof ScheduleKind.Type;

export const Schedule = Schema.Struct({ enabled: Schema.Boolean, time: Schema.String });
export type Schedule = typeof Schedule.Type;

// A schedule with what OpenCode says of its automation: when it is due next,
// and when it last ran and how (epoch ms; null when unknown or off).
export const ScheduleView = Schema.Struct({
  ...Schedule.fields,
  nextDueAt: Schema.NullOr(Schema.Finite),
  lastRunAt: Schema.NullOr(Schema.Finite),
  lastOutcome: Schema.NullOr(Schema.String),
});
export type ScheduleView = typeof ScheduleView.Type;

// Where one phase of the measuring job is.
export const PhaseState = Schema.Union([
  Schema.TaggedStruct("Pending", {}),
  Schema.TaggedStruct("Running", { since: Schema.Finite }),
  Schema.TaggedStruct("Done", { durationMs: Schema.Finite, summary: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("Failed", { message: Schema.String }),
  Schema.TaggedStruct("Skipped", { reason: Schema.String }),
]);
export type PhaseState = typeof PhaseState.Type;

export const PhaseView = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  tool: Schema.NullOr(Schema.String),
  state: PhaseState,
});
export type PhaseView = typeof PhaseView.Type;

// The plugin's measuring job, which only the owner starts: none, one going
// (with its phases, empty until the CLI lists them, and how long the newest
// measurements say it takes, null before any), or the last
// one failed, with its phases as they were. Several phases may run at once.
// Times are epoch milliseconds.
export const MeasureJobState = Schema.Union([
  Schema.TaggedStruct("Idle", {}),
  Schema.TaggedStruct("Running", {
    startedAt: Schema.Finite,
    expectedMs: Schema.NullOr(Schema.Finite),
    phases: Schema.Array(PhaseView),
  }),
  Schema.TaggedStruct("Failed", {
    message: Schema.String,
    at: Schema.Finite,
    phases: Schema.Array(PhaseView),
  }),
]);
export type MeasureJobState = typeof MeasureJobState.Type;

// Long work of the server part (server/jobs.ts): running, or done with its
// value (each method's own shape, which the window decodes), or failed with
// the reason. Times are epoch milliseconds.
export const JobView = Schema.Union([
  Schema.TaggedStruct("Running", { id: Schema.String, startedAt: Schema.Finite }),
  Schema.TaggedStruct("Done", { id: Schema.String, at: Schema.Finite, value: Schema.Unknown }),
  Schema.TaggedStruct("Failed", { id: Schema.String, at: Schema.Finite, message: Schema.String }),
]);
export type JobView = typeof JobView.Type;
