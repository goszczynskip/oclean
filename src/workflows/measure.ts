// Plans like `scan` (changing nothing on disk) through the engine's one survey (plan/surveyed.ts).
import { Effect, Option } from "effect";
import { type Measurement, measureView, volumeView } from "../domain/measure.ts";
import { DiskUsage } from "../strategy/DiskUsage.ts";
import { type ItemsView, reconcileItems } from "../domain/measureItem.ts";
import type { StepCategory } from "../domain/step.ts";
import type { PlannedPhase } from "../domain/measurePhase.ts";
import { ALL } from "../domain/records.ts";
import { nowSeconds } from "../system/clock.ts";
import type { EpochSeconds } from "../domain/primitives.ts";
import { Machine } from "../system/Machine.ts";
import { Store } from "../store/Store.ts";
import { Progress } from "../system/Progress.ts";
import { tagTrace } from "../system/telemetry/trace.ts";
import { Settings } from "../system/Settings.ts";
import { keepEntryOf } from "../domain/keepList.ts";
import { keptOwner } from "../engine/kept.ts";
import { Place } from "../system/Place.ts";
import { Places } from "../system/Places.ts";
import { PHASE_CONCURRENCY, planPhases, runPhase, START_ORDER } from "./measurePhases.ts";
import { itemViews } from "./itemViews.ts";
import { fromSurvey, withSystemRest } from "./measureSurvey.ts";
import { startRefusal } from "./fromMeasure.ts";
import { type DoneAction, settledItems, settledView } from "../domain/settled.ts";
import type { DoneRow } from "../domain/measureItem.ts";
import { type MeasureSnapshotId, NonNegativeInt } from "../domain/primitives.ts";
import { stopRulesOf } from "../engine/drivers/manifest.ts";
import { removesOwner } from "../engine/stopRules.ts";

const startOrder = (phases: ReadonlyArray<PlannedPhase>) =>
  phases.toSorted((a, b) => START_ORDER.indexOf(a.id) - START_ORDER.indexOf(b.id));

// The config in force, as the store records it: the measurement was taken
// with it.
const revisionNow = Effect.gen(function* () {
  const { file } = yield* Settings;
  return (yield* (yield* Store).syncConfigRevision(file, yield* nowSeconds)).id;
});

const measureAll = (startedAt: EpochSeconds) =>
  Effect.gen(function* () {
    const phases = yield* planPhases;
    yield* (yield* Progress).emit({ _tag: "Plan", phases });
    const context = { scope: ALL, now: startedAt };
    const ran = yield* Effect.forEach(startOrder(phases), (phase) => runPhase(phase, context), {
      concurrency: PHASE_CONCURRENCY,
    });
    // A phase that failed (the store, say) fails the measurement, after every
    // phase said how it ended.
    const results = yield* Effect.forEach(ran, ({ exit }) => exit);
    const measured = results.map((result) => result.measured);
    const survey = measured.find((one) => one.survey !== undefined)?.survey;
    const engine = fromSurvey(survey);
    const volume = results.find((result) => result.volume !== null)?.volume ?? null;
    const sourced = measured.flatMap((one) => one.entries);
    const entries = withSystemRest([...sourced, ...engine.entries], volume);
    const measurement: Measurement = {
      startedAt,
      takenAt: yield* nowSeconds,
      volume,
      entries,
      projects: measured.flatMap((one) => one.projects),
      phases: ran.map(({ timing }) => timing),
      items: reconcileItems(entries, [...measured.flatMap((one) => one.items), ...engine.items]),
      owners: engine.owners,
      conflicts: survey?.conflicts ?? [],
      skippedDrivers: survey?.skippedDrivers ?? [],
      skippedPlaces: yield* (yield* Places).skipped,
      machine: yield* (yield* Machine).identity,
      configRevision: yield* revisionNow,
    };
    const store = yield* Store;
    const id = yield* store.recordMeasurement(measurement);
    yield* tagTrace("oclean.measure", String(id));
    const recorded = yield* store.latestMeasurement;
    // Taken now, here, with the config in force: a run may start from it.
    return {
      ...measureView({
        id,
        ...measurement,
        tools: recorded?.tools ?? [],
        recentDurations: recorded?.recentDurations ?? [],
      }),
      startRefusal: null,
      // Nothing was taken of it yet (domain/settled.ts).
      taken: NonNegativeInt.make(0),
    };
  });

export const measure = Effect.gen(function* () {
  return yield* measureAll(yield* nowSeconds);
});

const doneActionOf = (row: DoneRow): DoneAction => ({
  owner: `${row.driver}/${row.key}`,
  action: row.id,
  category: row.category,
  frees: row.frees ?? 0,
  removesOwner: removesOwner(stopRulesOf(row.driver), row.kind),
  wholeNode: row.whole ? row.node : null,
});

// What runs took of a measurement since it was taken (domain/settled.ts).
const doneOf = (snapshot: MeasureSnapshotId) =>
  Effect.gen(function* () {
    const rows = yield* (yield* Store).doneSince(snapshot);
    return rows.map((row) => doneActionOf(row));
  });

// The newest measurement's items of one category, the largest first, without
// measuring again, as they stand after what runs took of them since; null before the first
// measurement. Each says how the owner keeps it now (engine/kept.ts), which may have changed since
// it was measured.
export const latestItems = (category: StepCategory) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const stored = yield* store.latestItems(category);
    if (stored === null) return null;
    const { file } = yield* Settings;
    const holds = yield* store.activeHolds(yield* nowSeconds);
    const { home } = yield* Place;
    const keeping = {
      kept: keptOwner(file, home, holds),
      keepable: (key: string) => keepEntryOf(key, home) !== null,
    };
    const settled = settledItems(stored, yield* doneOf(stored.snapshot), (action) =>
      removesOwner(stopRulesOf(action.owner.slice(0, action.owner.indexOf("/"))), action.kind),
    );
    return {
      snapshot: stored.snapshot,
      takenAt: stored.takenAt,
      category,
      items: itemViews(settled, keeping),
    } satisfies ItemsView;
  });

// The volume that holds the home folder as the system tells it now (Finder's
// figures, as a measurement records them); null when it cannot be read.
// Measures nothing else.
export const volumeNow = Effect.gen(function* () {
  const volume = yield* (yield* DiskUsage).volume.pipe(Effect.option);
  return Option.match(volume, { onNone: () => null, onSome: volumeView });
});

// The newest measurement, without measuring again, as it stands after what runs took of it since,
// with whether a run may start from it now; null before the first.
export const latestMeasure = Effect.gen(function* () {
  const store = yield* Store;
  const latest = yield* store.latestMeasurement;
  if (latest === null) return null;
  const acts = yield* store.measuredActs(latest.id, []);
  const refusal = acts === null ? null : yield* startRefusal(acts.snapshot);
  const view = settledView(measureView(latest), yield* doneOf(latest.id));
  return { ...view, startRefusal: refusal };
});
