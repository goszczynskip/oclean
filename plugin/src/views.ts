// The window imports the shapes: no Node.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import type { KeepListJson } from "../../src/contract/config.ts";
import { type RunJson, RunTrashJson, type ScanJson, StepJson } from "../../src/contract/run.ts";
import { Ask as CliAsk } from "../../src/domain/ask.ts";
import { ConfigChange as CliConfigChange } from "../../src/domain/configDiff.ts";
import { stateTags } from "../../src/domain/machine.ts";
import { MachineIdentity } from "../../src/domain/machineIdentity.ts";
import { RunRecord } from "../../src/domain/records.ts";
import { RunProgress } from "../../src/domain/runProgress.ts";
import { RunStatus } from "../../src/domain/runStatus.ts";
import { Decision as CliDecision } from "../../src/domain/step.ts";
import { Risk } from "../../src/engine/action.ts";
import { AppClosed, StepCategory, wire } from "./wire.ts";

// What a run's step is to the window: the CLI's step with its state and kind
// as words, what the owner decided while it waits, why it failed, what it
// said it did once done, and the machine it acts on.
const cli = StepJson.fields;

export const StepOutcomeView = Schema.Struct({
  freedBytes: cli.freed,
  note: Schema.NullOr(Schema.String),
});
export type StepOutcomeView = typeof StepOutcomeView.Type;

export const StepView = wire(
  Schema.Struct({
    ref: cli.ref,
    subject: cli.subject,
    kind: Schema.String,
    category: cli.category,
    state: Schema.Literals(stateTags),
    consent: cli.consent,
    description: cli.description,
    frees: cli.frees,
    lastActivity: cli.lastActivity,
    dirty: cli.dirty,
    bundleId: cli.bundleId,
    error: Schema.NullOr(Schema.String),
    decision: Schema.NullOr(CliDecision),
    outcome: Schema.NullOr(StepOutcomeView),
    action: cli.action,
    mode: cli.mode,
    alternativeOf: cli.alternativeOf,
    preselect: cli.preselect,
    details: cli.details,
    risk: Risk,
    owner: cli.owner,
    phase: cli.phase,
    ask: cli.ask,
    driver: cli.driver,
    driverLabel: cli.driverLabel,
    freed: cli.freed,
    freedHow: cli.freedHow,
    detail: cli.detail,
    blocker: cli.blocker,
    safety: cli.safety,
    node: cli.node,
    due: cli.due,
    machine: Schema.NullOr(MachineIdentity),
  }),
);
export type StepView = typeof StepView.Type;

export const RunView = wire(
  Schema.Struct({
    ...RunProgress.fields,
    ref: Schema.String,
    scope: RunRecord.fields.scope,
    session: RunRecord.fields.session,
    status: RunStatus,
    createdAt: RunRecord.fields.createdAt,
    steps: Schema.Array(StepView),
    configRevisionId: Schema.NullOr(Schema.Finite),
    latestConfigRevisionId: Schema.NullOr(Schema.Finite),
    configDiff: Schema.Array(CliConfigChange),
    scanRoots: Schema.Array(Schema.String),
    asks: Schema.Array(CliAsk),
    // What its steps put in the Trash and is there still; the owner may empty those only.
    inTrash: RunTrashJson,
  }),
);
export type RunView = typeof RunView.Type;

// What `apply` would do with a config, counted.
export const Preview = Schema.Struct({
  automatic: Schema.Finite,
  archive: Schema.Finite,
  trashOriginal: Schema.Finite,
  trashRepo: Schema.Finite,
  removeWorktree: Schema.Finite,
  frees: Schema.Finite,
});
export type Preview = typeof Preview.Type;

// One entry of a driver's keep list (src/domain/keepList.ts): its section (`apps`, `repos`, …)
// and the entry as config.json writes it, the item key it names, what the newest measurement calls
// it (else the entry), its category there, where its item is (an app's bundle) and why it is kept.
export const KeptOwner = Schema.Struct({
  section: Schema.String,
  value: Schema.String,
  key: Schema.String,
  label: Schema.String,
  category: Schema.NullOr(StepCategory),
  path: Schema.NullOr(Schema.String),
  reason: Schema.String,
});
export type KeptOwner = typeof KeptOwner.Type;

// Null when the step said nothing.
const outcomeOf = (step: StepJson): StepOutcomeView | null => {
  if (step.state._tag !== "Done") return null;
  const { freed, note } = step.state.outcome;
  return freed === null && note === null ? null : { freedBytes: freed?.bytes ?? null, note };
};

const errorOf = (step: StepJson): string | null => {
  if (step.state._tag === "Failed") return step.state.error;
  return step.state._tag === "Invalidated" ? step.state.reason : null;
};

const stepViewOf =
  (run: RunJson) =>
  (step: StepJson): StepView => ({
    ref: step.ref,
    subject: step.subject,
    kind: step.spec.kind,
    category: step.category,
    state: step.state._tag,
    consent: step.consent,
    description: step.description,
    frees: step.frees,
    lastActivity: step.lastActivity,
    dirty: step.dirty,
    bundleId: step.bundleId,
    error: errorOf(step),
    decision: step.state._tag === "Approved" ? step.state.approval.decision : null,
    outcome: outcomeOf(step),
    action: step.action,
    mode: step.mode,
    alternativeOf: step.alternativeOf,
    preselect: step.preselect,
    details: step.details,
    risk: step.spec.risk,
    owner: step.owner,
    phase: step.phase,
    ask: step.ask,
    driver: step.driver,
    driverLabel: step.driverLabel,
    freed: step.freed,
    freedHow: step.freedHow,
    detail: step.detail,
    blocker: step.blocker,
    safety: step.safety,
    node: step.node,
    due: step.due,
    machine: run.machine,
  });

export const runViewOf = (run: RunJson): RunView => ({
  ref: run.ref,
  scope: run.run.scope,
  session: run.run.session,
  status: run.status,
  createdAt: run.run.createdAt,
  steps: run.steps.map(stepViewOf(run)),
  configRevisionId: run.configRevisionId,
  latestConfigRevisionId: run.latestConfigRevisionId,
  configDiff: run.configDiff,
  scanRoots: run.scanRoots,
  inTrash: run.inTrash ?? { items: 0, bytes: 0 },
  totals: run.totals,
  groups: run.groups,
  asks: run.asks,
  acting: run.acting,
  paused: run.paused,
  resumable: run.resumable,
});

const count = (scan: ScanJson, kind: string) =>
  scan.planned.filter((step) => step.spec.kind === kind).length;

export const previewOf = (scan: ScanJson): Preview => ({
  automatic: scan.planned.filter((step) => !step.consent).length,
  archive: count(scan, "Archive"),
  trashOriginal: count(scan, "TrashOriginal"),
  trashRepo: count(scan, "TrashRepo"),
  removeWorktree: count(scan, "RemoveWorktree"),
  frees: scan.planned.reduce((sum, step) => sum + step.frees, 0),
});

export const keptOwnersOf = (view: KeepListJson): ReadonlyArray<KeptOwner> =>
  view.entries.map(({ section, value, key, label, category, path, reason }) => ({
    section,
    value,
    key,
    label,
    category,
    path,
    reason,
  }));

// What answering an ask did, in words, and the run as it is after (null
// before a run: a preflight's ask). The value of the `answerAsk` job.
export const Answered = Schema.Struct({
  message: Schema.String,
  run: Schema.NullOr(RunView),
  // How each app asked to close went (the CLI's AnsweredJson); absent when no app was.
  apps: Schema.optionalKey(Schema.Array(AppClosed)),
});
export type Answered = typeof Answered.Type;
