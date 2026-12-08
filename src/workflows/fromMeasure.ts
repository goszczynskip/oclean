// Laws: tests/oracles/fromMeasure.oracle.test.ts (F1–F3)
import { Effect } from "effect";
import { configDiff, formatConfigChange } from "../domain/configDiff.ts";
import { type ConfigFile, measureMaxAgeOf } from "../domain/configFile.ts";
import type { MeasuredActs, MeasuredSnapshot } from "../domain/measuredActs.ts";
import type { EpochSeconds, MeasureSnapshotId, RunId, StepNo } from "../domain/primitives.ts";
import { ALL } from "../domain/records.ts";
import type { PlannedStep } from "../domain/step.ts";
import { isDestructive } from "../domain/safety.ts";
import { exclusiveChoice } from "../engine/modes.ts";
import type { Selection } from "../engine/selection.ts";
import { type DriverPlannedStep, fromMeasured, fromStep } from "../engine/stepBridge.ts";
import { Refused } from "../errors.ts";
import { nowSeconds } from "../system/clock.ts";
import { recover } from "../run/drive.ts";
import { Lock } from "../system/Lock.ts";
import { Machine } from "../system/Machine.ts";
import { Settings } from "../system/Settings.ts";
import { meaningOf } from "../store/config.ts";
import { Store } from "../store/Store.ts";
import { openRun } from "./apply.ts";
import { actOnDecided } from "./act.ts";
import { recordDecisions } from "./consent.ts";
import { decidable } from "./decisionCheck.ts";
import { selectedActions } from "./selected.ts";
import { viewRun } from "./views.ts";

export interface FromMeasure {
  readonly snapshot: MeasureSnapshotId;
  // What was chosen: actions by id, owners' (or nodes') stops
  // (engine/selection.ts); each action it stands for becomes a step decided
  // for the Trash.
  readonly select: Selection;
  // Of those, the ones the owner confirmed remove something for good; "All":
  // every one of them that does.
  readonly confirmDestructive: ReadonlyArray<string> | "All";
  readonly discardChanges: boolean;
  // Open the run and record the decisions; act on none yet.
  readonly hold: boolean;
}

const refuse = (message: string) => Effect.fail(new Refused({ message }));

const MEASURE_AGAIN = "measure again";

const hoursOf = (seconds: number) => `${Math.round(seconds / 3600)} h`;

interface Now {
  readonly at: EpochSeconds;
  readonly maxAge: number;
  readonly machine: string;
  // config.json as it is now.
  readonly file: ConfigFile;
}

// The measurement, with the config it was taken with (null: none was recorded).
export interface Measured extends MeasuredSnapshot {
  readonly measuredWith: ConfigFile | null;
}

// The config the measurement was taken with means something else now: what changed, as the
// owner reads it (configDiff; a change it does not list still refuses: when unsure, keep).
const configRefusal = (name: string, measuredWith: ConfigFile | null, file: ConfigFile) => {
  if (measuredWith !== null && meaningOf(measuredWith) === meaningOf(file)) return null;
  const changes = measuredWith === null ? [] : configDiff(measuredWith, file);
  const what =
    changes.length === 0 ? "" : ` (${changes.map((one) => formatConfigChange(one)).join("; ")})`;
  return `config.json changed since ${name} was taken${what}: ${MEASURE_AGAIN}`;
};

// Why a run may not start from the snapshot; null when it may. config.json counts by what it
// means: written another way (keys or lists in another order), it is the same config.
export const snapshotRefusal = (snapshot: Measured, now: Now): string | null => {
  const name = `measurement ${snapshot.id}`;
  const age = now.at - snapshot.takenAt;
  if (age > now.maxAge) {
    return `${name} is ${hoursOf(age)} old, older than ${hoursOf(now.maxAge)}: ${MEASURE_AGAIN}`;
  }
  if (snapshot.machine !== now.machine) {
    return `${name} was taken on another machine: ${MEASURE_AGAIN}`;
  }
  return configRefusal(name, snapshot.measuredWith, now.file);
};

// The snapshot with the config it was taken with.
const measuredOf = (snapshot: MeasuredSnapshot) =>
  Effect.gen(function* () {
    if (snapshot.configRevision === null) return { ...snapshot, measuredWith: null };
    const revision = yield* (yield* Store).configRevision(snapshot.configRevision);
    return { ...snapshot, measuredWith: revision?.file ?? null };
  });

// Why a run may not start from the measurement now; null when it may. Records and changes
// nothing, so the panel asks it before anything else (preflight, the measurement's view).
export const startRefusal = (snapshot: MeasuredSnapshot) =>
  Effect.gen(function* () {
    const { file } = yield* Settings;
    const now: Now = {
      at: yield* nowSeconds,
      maxAge: measureMaxAgeOf(file),
      machine: (yield* (yield* Machine).identity).id,
      file,
    };
    return snapshotRefusal(yield* measuredOf(snapshot), now);
  });

// Each chosen action's step, in the order chosen; refused when one runs
// nothing (a report-only notice).
const stepsOf = (acts: MeasuredActs, ids: ReadonlyArray<string>) => {
  const steps = ids.map((id) => {
    const action = acts.actions.find((one) => one.id === id);
    return { id, step: action === undefined ? null : fromMeasured(action) };
  });
  const idle = steps.filter(({ step }) => step === null).map(({ id }) => id);
  if (idle.length > 0) {
    return refuse(`${idle.join(", ")} runs nothing from this measurement: ${MEASURE_AGAIN}`);
  }
  return Effect.succeed(steps.flatMap(({ step }) => (step === null ? [] : [step])));
};

// The chosen actions decided for the Trash at once: neither of two ways of
// one item (the run asks which), nor one the step machine refuses as the
// owner said it (the run asks for what it needs).
const decidedAtOnce = (
  steps: ReadonlyArray<DriverPlannedStep>,
  chosen: Chosen,
  at: EpochSeconds,
): ReadonlySet<string> => {
  const paired = new Set(
    exclusiveChoice(steps.map((step) => ({ item: step, proposal: fromStep(step.spec) })))
      .flat()
      .map((step) => fromStep(step.spec).id),
  );
  const decided = steps.filter((step) => {
    const ref = fromStep(step.spec).id;
    const consent = {
      discardChanges: chosen.discardChanges,
      confirmed: chosen.confirmDestructive.includes(ref),
    };
    return !paired.has(ref) && decidable(step.spec, "Trash", consent, at);
  });
  return new Set(decided.map((step) => fromStep(step.spec).id));
};

// The choice as actions: what the selection stands for, and which of them
// the owner confirmed.
interface Chosen {
  readonly select: ReadonlyArray<string>;
  readonly confirmDestructive: ReadonlyArray<string>;
  readonly discardChanges: boolean;
}

const strayRefusal = (chosen: Chosen) => {
  const stray = chosen.confirmDestructive.filter((id) => !chosen.select.includes(id));
  return stray.length === 0 ? null : `--confirm-destructive ${stray.join(", ")} needs it selected`;
};

const confirmedOf = (given: FromMeasure, acts: MeasuredActs): ReadonlyArray<string> =>
  given.confirmDestructive === "All"
    ? acts.actions.filter((action) => isDestructive(action)).map((action) => action.id)
    : given.confirmDestructive;

const checked = (given: FromMeasure) =>
  Effect.gen(function* () {
    if (given.select.length === 0) return yield* refuse("choose what to clean (--select)");
    const store = yield* Store;
    const { file } = yield* Settings;
    const at = yield* nowSeconds;
    // The config in force, recorded: the run is planned on it.
    yield* store.syncConfigRevision(file, at);
    const found = yield* store.measuredActs(given.snapshot, []);
    if (found === null) return yield* refuse(`there is no measurement ${given.snapshot}`);
    // A selection never takes no action: a stop has some (stops.ts), and a
    // whole removal keeps itself.
    const ids = [...new Set(yield* selectedActions(given.snapshot, given.select))];
    const acts = (yield* store.measuredActs(given.snapshot, ids)) ?? found;
    const stale = yield* startRefusal(acts.snapshot);
    if (stale !== null) return yield* refuse(stale);
    const steps = yield* stepsOf(acts, ids);
    const chosen: Chosen = {
      select: ids,
      confirmDestructive: confirmedOf(given, acts),
      discardChanges: given.discardChanges,
    };
    const refused = strayRefusal(chosen);
    if (refused !== null) return yield* refuse(refused);
    return { steps, at, chosen, decided: decidedAtOnce(steps, chosen, at) };
  });

// The run's step numbers of these actions.
const stepsNamed = (runId: RunId, ids: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const steps = yield* (yield* Store).steps(runId);
    return steps.flatMap((step): ReadonlyArray<StepNo> =>
      ids.has(fromStep(step.spec).id) ? [step.no] : [],
    );
  });

export const applyFromMeasure = (chosen: FromMeasure) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* (yield* Lock).acquire;
      yield* recover;
      const { steps, at, decided, chosen: taken } = yield* checked(chosen);
      const planned: ReadonlyArray<PlannedStep> = steps;
      const runId = yield* openRun({
        createdAt: at,
        scope: ALL,
        session: null,
        steps: planned,
        snapshot: chosen.snapshot,
      });
      const now = yield* stepsNamed(runId, decided);
      yield* recordDecisions(runId, {
        decide: now.map((no) => ({ no, decision: "Trash" as const })),
        undecide: [],
        discardChanges: chosen.discardChanges,
        // A confirmation goes with a step decided now; one asked about
        // (both ways chosen) is confirmed by its answer.
        confirmDestructive: yield* stepsNamed(
          runId,
          new Set(taken.confirmDestructive.filter((id) => decided.has(id))),
        ),
      });
      if (chosen.hold || now.length === 0) return yield* viewRun(runId);
      return yield* actOnDecided(runId);
    }),
  );
