// Rows are decoded with Schema on the way out; a step moves only through the state machine, with a
// compare-and-set on its state (runs.ts).
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { Context, Effect, Exit, Layer, type Option } from "effect";
import type { StepChanged, StoreError } from "../errors.ts";
import type { IllegalTransition, StepEvent } from "../domain/machine.ts";
import type { ConfigFile } from "../domain/configFile.ts";
import type { CachedSize, Measurement, MeasurementRecord } from "../domain/measure.ts";
import type { DoneRow, StoredItems } from "../domain/measureItem.ts";
import type { MeasuredActs, MeasuredOwnerActs } from "../domain/measuredActs.ts";
import {
  type AbsolutePath,
  type BundleId,
  type ConfigRevisionId,
  type EpochSeconds,
  type MeasureSnapshotId,
  type RunId,
} from "../domain/primitives.ts";
import type { KeyedHoldKind } from "../domain/keepTarget.ts";
import {
  type AppMeasure,
  type ArchiveRecord,
  type ConfigRevision,
  type HoldOrigin,
  type HoldRecord,
  type NewArchive,
  type RunRecord,
  type RunScope,
} from "../domain/records.ts";
import { type PlannedStep, type StateTag, type Step, type StepCategory } from "../domain/step.ts";
import { attempt, type Fx } from "./attempt.ts";
import { canonicalRevisions, configApi } from "./config.ts";
import { holdsApi, type NewAppHold, type NewKeyedHold } from "./holds.ts";
import { measureApi } from "./measure.ts";
import { measureActsApi } from "./measureActs.ts";
import { measureLookupsApi } from "./measureLookups.ts";
import { type OnForeignHistory, ownHistory } from "./history.ts";
import { keptApi } from "./kept.ts";
import { migrated } from "./migrated.ts";
import { type NewRun, runsApi } from "./runs.ts";
import { trashedApi } from "./trashed.ts";
import { measureDoneApi } from "./measureDone.ts";
import type { TrashedPath } from "../domain/outcome.ts";

export interface StoreApi {
  // Runs `effect` as one transaction: every write it makes, or none when it
  // fails or is interrupted. Nothing outside the database may happen in it.
  readonly atomically: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | StoreError, R>;
  readonly createRun: (input: NewRun) => Fx<RunId>;
  // The newest run of all, whatever its scope.
  readonly latestRunId: Fx<Option.Option<RunId>>;
  // The newest run of each scope: a run supersedes only runs of its own scope.
  readonly newestRunIds: Fx<ReadonlyArray<RunId>>;
  readonly newestRunIdOf: (scope: RunScope) => Fx<Option.Option<RunId>>;
  readonly run: (id: RunId) => Fx<Option.Option<RunRecord>>;
  // Pauses (no step starts) or resumes a run.
  readonly setPaused: (id: RunId, paused: boolean) => Fx<void>;
  readonly recentRuns: (limit: number) => Fx<ReadonlyArray<RunRecord>>;
  readonly steps: (runId: RunId) => Fx<ReadonlyArray<Step>>;
  readonly stepsIn: (states: ReadonlyArray<StateTag>) => Fx<ReadonlyArray<Step>>;
  readonly move: (
    step: Step,
    event: StepEvent,
  ) => Effect.Effect<Step, StoreError | IllegalTransition | StepChanged>;
  readonly proposedBefore: (runId: RunId, planned: PlannedStep) => Fx<boolean>;
  readonly lastGc: Fx<ReadonlyMap<string, EpochSeconds>>;
  readonly presentArchives: Fx<ReadonlyMap<AbsolutePath, ArchiveRecord>>;
  readonly addArchive: (archive: NewArchive) => Fx<void>;
  readonly deleteArchive: (file: AbsolutePath, at: EpochSeconds) => Fx<boolean>;
  readonly activeHolds: (now: EpochSeconds) => Fx<ReadonlyArray<HoldRecord>>;
  readonly addRepoHold: (
    path: AbsolutePath,
    origin: HoldOrigin,
    at: EpochSeconds,
    until: EpochSeconds | null,
  ) => Fx<void>;
  readonly releaseRepoHold: (path: AbsolutePath, at: EpochSeconds) => Fx<boolean>;
  readonly addAppHold: (input: NewAppHold) => Fx<void>;
  readonly releaseAppHold: (bundleId: BundleId, at: EpochSeconds) => Fx<boolean>;
  readonly addKeyedHold: (input: NewKeyedHold) => Fx<void>;
  readonly releaseKeyedHold: (kind: KeyedHoldKind, key: string, at: EpochSeconds) => Fx<boolean>;
  // The newest config revision, which is the one in force; null before any.
  readonly latestConfigRevision: Fx<ConfigRevision | null>;
  readonly configRevision: (id: ConfigRevisionId) => Fx<ConfigRevision | null>;
  // Records `file` as a new revision unless the newest one says the same.
  readonly syncConfigRevision: (file: ConfigFile, at: EpochSeconds) => Fx<ConfigRevision>;
  readonly appMeasures: Fx<ReadonlyMap<AbsolutePath, AppMeasure>>;
  readonly recordAppMeasure: (measure: AppMeasure) => Fx<void>;
  readonly recordMeasurement: (measurement: Measurement) => Fx<MeasureSnapshotId>;
  // The newest measurement; null before any.
  readonly latestMeasurement: Fx<MeasurementRecord | null>;
  // The newest measurement's items of one category, the largest first; null
  // before any measurement.
  readonly latestItems: (category: StepCategory) => Fx<StoredItems | null>;
  // The measured actions of a snapshot a step finished Done since it was taken.
  readonly doneSince: (snapshot: MeasureSnapshotId) => Fx<ReadonlyArray<DoneRow>>;
  // What a run put in the Trash and has not emptied from it (store/trashed.ts).
  readonly runTrashed: (runId: RunId) => Fx<ReadonlyArray<TrashedPath>>;
  readonly markEmptied: (
    runId: RunId,
    trashed: ReadonlyArray<string>,
    at: EpochSeconds,
  ) => Fx<void>;
  // A snapshot's time, machine and config with the actions of these ids;
  // null when there is no such snapshot.
  readonly measuredActs: (
    snapshot: MeasureSnapshotId,
    ids: ReadonlyArray<string>,
  ) => Fx<MeasuredActs | null>;
  // The owners a selection names, by item key or by one of their actions'
  // ids, each with every action and its graph.
  readonly measuredOwnerActs: (
    snapshot: MeasureSnapshotId,
    named: { readonly owners: ReadonlyArray<string>; readonly actions: ReadonlyArray<string> },
  ) => Fx<ReadonlyArray<MeasuredOwnerActs>>;
  // Every folder size kept for measuring again, by path.
  readonly cachedSizes: Fx<ReadonlyMap<AbsolutePath, CachedSize>>;
  readonly recordSizes: (sizes: ReadonlyArray<CachedSize>) => Fx<void>;
  // The newest measurement's owners of these item keys (`<driver>/<key>`):
  // what it calls them, their category and where their item is.
  readonly latestOwners: (keys: ReadonlyArray<string>) => Fx<
    ReadonlyArray<{
      readonly key: string;
      readonly label: string;
      readonly category: StepCategory;
      readonly path: string | null;
    }>
  >;
  // For each of these paths an owner of the newest measurement claims, that
  // owner's app bundle.
  readonly knownBundles: (
    paths: ReadonlyArray<string>,
  ) => Fx<ReadonlyArray<{ readonly path: string; readonly bundle: string }>>;
}

const atomicallyWith =
  (sqlite: Database.Database): StoreApi["atomically"] =>
  (effect) => {
    const rollback = Effect.sync(() => {
      if (sqlite.inTransaction) sqlite.exec("ROLLBACK");
    });
    const commit = attempt("commit", () => sqlite.exec("COMMIT")).pipe(
      Effect.onError(() => rollback),
    );
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* attempt("begin", () => sqlite.exec("BEGIN IMMEDIATE"));
        const exit = yield* Effect.exit(restore(effect));
        if (Exit.isFailure(exit)) {
          yield* rollback;
          return yield* exit;
        }
        yield* commit;
        return exit.value;
      }),
    );
  };

const open = (file: string, onForeign: OnForeignHistory) =>
  ownHistory(file, onForeign).pipe(
    Effect.andThen(
      Effect.acquireRelease(
        attempt("open database", () => {
          if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
          const sqlite = new Database(file);
          try {
            sqlite.pragma("busy_timeout = 5000");
            sqlite.pragma("journal_mode = WAL");
          } catch (error) {
            // Refused while another process switched it (attempt.ts tries again): not left open.
            sqlite.close();
            throw error;
          }
          return sqlite;
        }),
        (sqlite) => Effect.sync(() => sqlite.close()),
      ),
    ),
    Effect.flatMap((sqlite) => migrated(sqlite).pipe(Effect.map((db) => ({ sqlite, db })))),
    // A read-only program records nothing: its revisions are compared by meaning as read.
    Effect.tap(({ db }) =>
      onForeign === "Refuse"
        ? Effect.void
        : attempt("record config revisions canonically", () => canonicalRevisions(db)),
    ),
  );

export class Store extends Context.Service<Store, StoreApi>()("mac-cleanup/Store") {
  // `file` is a path, or ":memory:" for a store that lives as long as the layer.
  // A file of a migration history this version does not have is set aside
  // and a fresh one starts, or, read-only, refused (history.ts).
  static readonly layer = (file: string, onForeign: OnForeignHistory = "SetAside") =>
    Layer.effect(
      Store,
      open(file, onForeign).pipe(
        Effect.map(({ sqlite, db }) =>
          Store.of({
            atomically: atomicallyWith(sqlite),
            ...runsApi(db),
            ...keptApi(db),
            ...holdsApi(db),
            ...configApi(db),
            ...measureApi(db),
            ...measureActsApi(db),
            ...measureLookupsApi(db),
            ...trashedApi(db),
            ...measureDoneApi(db),
          }),
        ),
      ),
    );
}
