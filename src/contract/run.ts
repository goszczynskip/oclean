// The CLI encodes with these (src/cli/json.ts), the plugin decodes with them. No Node here: the
// plugin's window imports these too.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { AppClosed, Ask } from "../domain/ask.ts";
import { Blocker } from "../domain/blocker.ts";
import { ConfigChange } from "../domain/configDiff.ts";
import { MachineIdentity } from "../domain/machineIdentity.ts";
import { FreedHow } from "../domain/outcome.ts";
import {
  AbsolutePath,
  BundleId,
  Bytes,
  ConfigRevisionId,
  EpochSeconds,
  NonNegativeInt,
} from "../domain/primitives.ts";
import { ProjectDetail } from "../domain/project.ts";
import { AppSighting, HoldRecord, RunRecord } from "../domain/records.ts";
import { Phase, RunProgress } from "../domain/runProgress.ts";
import { RunStatus } from "../domain/runStatus.ts";
import { SafetyClass } from "../domain/safety.ts";
import { Step, StepCategory } from "../domain/step.ts";
import { Mode } from "../engine/action.ts";
import { NodeAt } from "../engine/graph.ts";
import { ActionId, DriverId } from "../engine/ids.ts";
import { DriverStepSpec } from "../engine/stepBridge.ts";

// What a step says of its action: its id, its mode, the action a Deeper one
// replaces, whether the review ticks it in advance, the longer words for a
// tooltip, whether it removes something for good, the node of its owner's
// graph it acts on and whether it is due.
const actionFields = {
  action: ActionId,
  mode: Mode,
  alternativeOf: Schema.NullOr(ActionId),
  preselect: Schema.Boolean,
  details: Schema.NullOr(Schema.String),
  safety: SafetyClass,
  node: Schema.NullOr(NodeAt),
  due: Schema.Boolean,
};

// The words a client shows for any step: its category, whether it waits for
// consent, what it does and what it frees.
const wordFields = {
  category: StepCategory,
  consent: Schema.Boolean,
  description: Schema.String,
  frees: Bytes,
};

// What the review needs to know of a step before the owner decides: when the
// repository was last used and whether it has uncommitted changes (a repos
// step), and the app a step removes (an app's uninstall).
const factFields = {
  lastActivity: Schema.NullOr(EpochSeconds),
  dirty: Schema.Boolean,
  bundleId: Schema.NullOr(BundleId),
};

// A step of a run with its progress: its driver and whose it is, what it freed
// and how that is known, why it ended as it did, what is in its way, its phase
// and the ask it waits on.
export const StepJson = Schema.Struct({
  ...Step.fields,
  ...actionFields,
  ...wordFields,
  ...factFields,
  ref: Schema.String,
  driver: DriverId,
  driverLabel: Schema.String,
  owner: Schema.String,
  freed: Schema.NullOr(Bytes),
  freedHow: Schema.NullOr(FreedHow),
  detail: Schema.NullOr(Schema.String),
  blocker: Schema.NullOr(Blocker),
  phase: Phase,
  ask: Schema.NullOr(Schema.String),
});
export type StepJson = typeof StepJson.Type;

export const RunTrashJson = Schema.Struct({
  items: NonNegativeInt,
  bytes: Schema.NullOr(NonNegativeInt),
});
export type RunTrashJson = typeof RunTrashJson.Type;

export const RunJson = Schema.Struct({
  ...RunProgress.fields,
  run: RunRecord,
  ref: Schema.String,
  status: RunStatus,
  steps: Schema.Array(StepJson),
  // The config the run was planned on, the one in force now, and what changed
  // between them.
  configRevisionId: Schema.NullOr(ConfigRevisionId),
  latestConfigRevisionId: Schema.NullOr(ConfigRevisionId),
  configDiff: Schema.Array(ConfigChange),
  // The scan roots of the config it was planned on, to group its steps.
  scanRoots: Schema.Array(AbsolutePath),
  progress: RunProgress,
  asks: Schema.Array(Ask),
  // The machine it ran on: the root of the graph its steps act in.
  machine: Schema.NullOr(MachineIdentity),
  // What its steps put in the Trash and is there still (`cleanup empty-trash --run` empties those
  // only); left out by an older CLI.
  inTrash: Schema.optionalKey(RunTrashJson),
});
export type RunJson = typeof RunJson.Type;

// What `cleanup empty-trash --run <ref> --confirm --json` prints.
export const EmptiedJson = Schema.Struct({
  emptied: NonNegativeInt,
  gone: NonNegativeInt,
  kept: Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
});
export type EmptiedJson = typeof EmptiedJson.Type;

// `report --json` before the first run.
export const ReportJson = Schema.NullOr(RunJson);
export type ReportJson = typeof ReportJson.Type;

// A step `apply` would plan now.
export const PlannedJson = Schema.Struct({
  subject: AbsolutePath,
  spec: DriverStepSpec,
  ...actionFields,
  ...wordFields,
});
export type PlannedJson = typeof PlannedJson.Type;

export const ScanJson = Schema.Struct({
  planned: Schema.Array(PlannedJson),
  // What was looked at and left alone, with why.
  skipped: Schema.Array(Schema.Struct({ path: AbsolutePath, reason: Schema.String })),
  openRun: Schema.NullOr(RunJson),
  holds: Schema.Array(HoldRecord),
  apps: Schema.Array(AppSighting),
  // The machine scanned: the root of every step's graph.
  machine: MachineIdentity,
});
export type ScanJson = typeof ScanJson.Type;

// One project (a repository and its worktrees): its bytes by where they are,
// the steps a run over it would plan now, and what is kept in it.
export const ProjectJson = ProjectDetail;
export type ProjectJson = typeof ProjectJson.Type;

// What answering an ask did, in words, and the run after it (null before a
// run: a preflight's ask).
export const AnsweredJson = Schema.Struct({
  message: Schema.String,
  run: Schema.NullOr(RunJson),
  // How each app asked to close went, for the panel's row of it; absent when no app was.
  apps: Schema.optionalKey(Schema.Array(AppClosed)),
});
export type AnsweredJson = typeof AnsweredJson.Type;

// Chosen actions that cannot run from here, and why (the host runs this program and is in their
// way): left out, never asked.
export const Withheld = Schema.Struct({
  actions: Schema.Array(Schema.String),
  reason: Schema.String,
});
export type Withheld = typeof Withheld.Type;

// What the actions chosen in a measurement would ask before they act. A refusal (the measurement
// is stale: too old, of another machine or config) comes first and alone: nothing is probed or
// asked. The run's own asks (listAsks) have neither.
export const PreflightJson = Schema.Struct({
  asks: Schema.Array(Ask),
  withheld: Schema.optionalKey(Schema.Array(Withheld)),
  refusal: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type PreflightJson = typeof PreflightJson.Type;

// Whether a cleanup runs now (some process holds the lock), the session of
// each recent run by session id, where new run sessions go, and what the
// newest run waits for: its steps waiting for consent, what they would free,
// how many the owner decided, and whether config.json changed since it was
// planned.
export const StatusJson = Schema.Struct({
  running: Schema.Boolean,
  sessions: Schema.Record(Schema.String, Schema.String),
  sessionDir: Schema.String,
  // The Disk panel's line in OpenCode's bottom bar shows (config.json `disk_strip`).
  diskStrip: Schema.Boolean,
  latest: Schema.NullOr(
    Schema.Struct({
      ref: Schema.String,
      status: RunStatus,
      createdAt: EpochSeconds,
      awaiting: NonNegativeInt,
      frees: NonNegativeInt,
      decided: NonNegativeInt,
      configChanged: Schema.Boolean,
    }),
  ),
});
export type StatusJson = typeof StatusJson.Type;
