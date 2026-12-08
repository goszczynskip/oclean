// Carries the words a client needs (step ids as written on the command line, what it does and
// frees), so no client repeats the CLI's wording or reads a driver's facts.
import { Option, Schema } from "effect";
import {
  AppIconsJson,
  AppsJson,
  ConfigJson,
  DiscoverJson,
  KeepListJson,
  KeptAppJson,
  KeptJson,
  ReleasedAppJson,
  ReleasedJson,
} from "../contract/config.ts";
import { ItemsJson, MeasureJson, VolumeJson } from "../contract/measure.ts";
import { MergedPrJson, PrCleanedJson } from "../contract/pr.ts";
import {
  AnsweredJson,
  EmptiedJson,
  PreflightJson,
  ProjectJson,
  ReportJson,
  RunJson,
  ScanJson,
  StatusJson,
  type StepJson,
} from "../contract/run.ts";
import { keepTargetOf } from "../domain/keepTarget.ts";
import { traitsOf } from "../domain/machine.ts";
import { runRef, stepRef } from "../domain/primitives.ts";
import { phaseOf } from "../domain/runProgress.ts";
import { categoryOf, needsConsent, type PlannedStep, type Step } from "../domain/step.ts";
import type { StepSpec } from "../domain/step.ts";
import { isDue, safetyOf } from "../engine/action.ts";
import { driverLabelOf } from "../engine/categories.ts";
import { REPOS, RootFacts } from "../engine/drivers/repos/model.ts";
import { modeOf, preselectOf } from "../engine/modes.ts";
import { fromStep } from "../engine/stepBridge.ts";
import { describeSpec, freedBy } from "../text/describe.ts";
import type { Answered } from "../workflows/asks.ts";
import { askOfStep } from "../workflows/askDerive.ts";
import type { ScanView } from "../workflows/scan.ts";
import type { RunView } from "../workflows/views.ts";

// The value as its schema writes it. A value its schema refuses is a defect:
// the CLI and its contract disagree.
const encoder =
  <S extends Schema.Top & { readonly DecodingServices: never; readonly EncodingServices: never }>(
    schema: S,
  ) =>
  (value: S["Type"]): unknown =>
    Schema.encodeSync(schema)(value);

// A step's action and mode, the action it replaces (by id), whether the
// review ticks it in advance, the longer words for a tooltip, whether it
// removes something for good, the node it acts on and whether it is due.
const actionOf = (spec: StepSpec) => {
  const proposal = fromStep(spec);
  return {
    action: proposal.id,
    mode: modeOf(proposal),
    alternativeOf: proposal.alternativeOf ?? null,
    preselect: preselectOf(proposal),
    details: proposal.details ?? null,
    safety: safetyOf(proposal),
    node: proposal.node ?? null,
    due: isDue(proposal),
  };
};

const wordsOf = (spec: StepSpec) => ({
  category: categoryOf(spec),
  consent: needsConsent(spec),
  description: describeSpec(spec),
  frees: freedBy(spec),
});

const decodeRepoFacts = Schema.decodeUnknownOption(RootFacts);

// When the repository was last used and whether it has uncommitted changes,
// for a repos step (a worktree removal whose facts cannot say is taken to,
// as its consent is: traitsOf); the app an uninstall removes.
const factsOf = (step: Step) => {
  const spec = step.spec;
  const repo = spec.driver === REPOS ? Option.getOrNull(decodeRepoFacts(spec.facts)) : null;
  const kept = keepTargetOf(step.subject, spec);
  return {
    lastActivity: repo?.facts.lastActivity ?? null,
    dirty: repo?.facts.dirty === true || traitsOf(spec).losesChanges,
    bundleId: kept?._tag === "App" ? kept.bundleId : null,
  };
};

const detailOf = (step: Step): string | null => {
  const state = step.state;
  if (state._tag === "Done") return state.outcome.note;
  if (state._tag === "Failed") return state.error;
  if (state._tag === "Invalidated") return state.reason;
  if (state._tag === "Withdrawn" || state._tag === "Held") return state.reason;
  return null;
};

// What a step's progress shows: its driver, whose it is, what it freed and
// how that is known, why it ended as it did, and what is in its way.
const progressOf = (step: Step) => {
  const spec = step.spec;
  const state = step.state;
  const freed = state._tag === "Done" ? state.outcome.freed : null;
  return {
    driver: spec.driver,
    driverLabel: driverLabelOf(spec.driver),
    owner: spec.owner.label,
    freed: freed?.bytes ?? null,
    freedHow: freed?._tag ?? null,
    detail: detailOf(step),
    blocker: state._tag === "Held" ? state.blocker : null,
    phase: phaseOf(step),
  };
};

const stepOf = (step: Step, asked: ReadonlyMap<string, string>): StepJson => ({
  ...step,
  ...actionOf(step.spec),
  ...wordsOf(step.spec),
  ...factsOf(step),
  ...progressOf(step),
  ask: asked.get(stepRef(step.no)) ?? null,
  ref: stepRef(step.no),
});

const runOf = (view: RunView): RunJson => {
  const asked = askOfStep(view.asks);
  return {
    ...view,
    ...view.progress,
    ref: runRef(view.run.id),
    machine: view.run.machine,
    steps: view.steps.map((step) => stepOf(step, asked)),
  };
};

const plannedOf = (step: PlannedStep) => ({
  ...step,
  ...actionOf(step.spec),
  ...wordsOf(step.spec),
});

const encodeRun = encoder(RunJson);
const encodeReport = encoder(ReportJson);
const encodeScan = encoder(ScanJson);
const encodeAnswered = encoder(AnsweredJson);

export const runJson = (view: RunView) => encodeRun(runOf(view));

export const reportJson = (view: RunView | null) =>
  encodeReport(view === null ? null : runOf(view));

export const scanJson = (scan: ScanView) =>
  encodeScan({
    ...scan,
    planned: scan.planned.map((step) => plannedOf(step)),
    openRun: scan.openRun === null ? null : runOf(scan.openRun),
  });

export const answeredJson = (answered: Answered) =>
  encodeAnswered({
    message: answered.message,
    run: answered.run === null ? null : runOf(answered.run),
    ...(answered.apps === undefined ? {} : { apps: answered.apps }),
  });

export const statusJson = encoder(StatusJson);
export const emptiedJson = encoder(EmptiedJson);
export const preflightJson = encoder(PreflightJson);
export const projectJson = encoder(ProjectJson);
export const measureJson = encoder(MeasureJson);
export const itemsJson = encoder(ItemsJson);
export const volumeJson = encoder(VolumeJson);
export const configJson = encoder(ConfigJson);
export const keepListJson = encoder(KeepListJson);
export const discoverJson = encoder(DiscoverJson);
export const appsJson = encoder(AppsJson);
export const appIconsJson = encoder(AppIconsJson);
export const keptJson = encoder(KeptJson);
export const keptAppJson = encoder(KeptAppJson);
export const releasedJson = encoder(ReleasedJson);
export const releasedAppJson = encoder(ReleasedAppJson);
export const mergedPrJson = encoder(MergedPrJson);
export const prCleanedJson = encoder(PrCleanedJson);
