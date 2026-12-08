// Written in one transaction, so a snapshot is whole or absent.
import { and, desc, eq, getTableColumns } from "drizzle-orm";
import { Effect, Schema } from "effect";
import {
  CachedSize,
  ESTIMATE_FROM,
  type Measurement,
  MeasurementRecord,
} from "../domain/measure.ts";
import { StoredItems } from "../domain/measureItem.ts";
import { ConflictCandidate } from "../domain/measureOwner.ts";
import { MeasureSnapshotId } from "../domain/primitives.ts";
import type { StepCategory } from "../domain/step.ts";
import { attempt, decodeAll, decoded, type Fx, jsonOf } from "./attempt.ts";
import { type Db, machineOf, recordMachine, type Tx } from "./db.ts";
import * as tables from "./schema.ts";
import * as surveyTables from "./schemaSurvey.ts";
import { actionsOf, insertOwner, nodesOf, toolsOf } from "./measureOwners.ts";

const Candidates = Schema.fromJsonString(Schema.Array(ConflictCandidate));
const encodeCandidates = Schema.encodeSync(Candidates);

const insertSurvey = (db: Tx, id: number, measurement: Measurement) => {
  for (const owner of measurement.owners) insertOwner(db, id, owner);
  for (const { candidates, ...conflict } of measurement.conflicts) {
    db.insert(surveyTables.measureConflict)
      .values({ snapshotId: id, ...conflict, candidates: encodeCandidates(candidates) })
      .run();
  }
  for (const skipped of measurement.skippedDrivers) {
    db.insert(surveyTables.measureSkippedDriver)
      .values({ snapshotId: id, ...skipped })
      .run();
  }
  for (const skipped of measurement.skippedPlaces) {
    db.insert(surveyTables.measureSkippedPlace)
      .values({ snapshotId: id, ...skipped })
      .run();
  }
};

const insertRows = (db: Tx, id: number, measurement: Measurement) => {
  for (const entry of measurement.entries) {
    db.insert(tables.measureEntry)
      .values({ snapshotId: id, ...entry })
      .run();
  }
  for (const project of measurement.projects) {
    db.insert(tables.measureProject)
      .values({ snapshotId: id, ...project })
      .run();
  }
  for (const item of measurement.items) {
    db.insert(tables.measureItem)
      .values({ snapshotId: id, ...item })
      .run();
  }
  for (const phase of measurement.phases) {
    db.insert(tables.measurePhase)
      .values({
        snapshotId: id,
        phase: phase.id,
        durationMs: phase.durationMs,
        status: phase.status,
      })
      .run();
  }
  insertSurvey(db, id, measurement);
};

const insertMeasurement = (db: Db, measurement: Measurement): number =>
  db.transaction((tx) => {
    const machine = measurement.machine;
    recordMachine(tx, machine, measurement.takenAt);
    const created = tx
      .insert(tables.measureSnapshot)
      .values({
        startedAt: measurement.startedAt,
        takenAt: measurement.takenAt,
        volumeTotal: measurement.volume?.totalBytes ?? null,
        volumeAvailable: measurement.volume?.availableBytes ?? null,
        volumePurgeable: measurement.volume?.purgeableBytes ?? null,
        machineId: machine.id,
        configRevisionId: measurement.configRevision,
      })
      .returning({ id: tables.measureSnapshot.id })
      .get();
    insertRows(tx, created.id, measurement);
    return created.id;
  });

const rowsOf = (db: Db, id: number) => ({
  entries: db
    .select()
    .from(tables.measureEntry)
    .where(eq(tables.measureEntry.snapshotId, id))
    .all(),
  projects: db
    .select()
    .from(tables.measureProject)
    .where(eq(tables.measureProject.snapshotId, id))
    .orderBy(tables.measureProject.path)
    .all(),
  phases: db.select().from(tables.measurePhase).where(eq(tables.measurePhase.snapshotId, id)).all(),
  conflicts: db
    .select()
    .from(surveyTables.measureConflict)
    .where(eq(surveyTables.measureConflict.snapshotId, id))
    .orderBy(surveyTables.measureConflict.path)
    .all(),
  skippedDrivers: db
    .select()
    .from(surveyTables.measureSkippedDriver)
    .where(eq(surveyTables.measureSkippedDriver.snapshotId, id))
    .orderBy(surveyTables.measureSkippedDriver.driver)
    .all(),
  skippedPlaces: db
    .select()
    .from(surveyTables.measureSkippedPlace)
    .where(eq(surveyTables.measureSkippedPlace.snapshotId, id))
    .orderBy(surveyTables.measureSkippedPlace.path)
    .all(),
});

// How long the newest snapshots took, in seconds, the newest first.
const recentDurations = (db: Db) =>
  db
    .select({
      startedAt: tables.measureSnapshot.startedAt,
      takenAt: tables.measureSnapshot.takenAt,
    })
    .from(tables.measureSnapshot)
    .orderBy(desc(tables.measureSnapshot.id))
    .limit(ESTIMATE_FROM)
    .all()
    .map(({ startedAt, takenAt }) => Math.max(0, takenAt - startedAt));

// The newest snapshot with its rows, as the domain's shape for Schema to check.
const newestMeasurement = (db: Db) => {
  const snapshot = db
    .select()
    .from(tables.measureSnapshot)
    .orderBy(desc(tables.measureSnapshot.id))
    .limit(1)
    .get();
  if (snapshot === undefined) return null;
  const { entries, projects, phases, conflicts, skippedDrivers, skippedPlaces } = rowsOf(
    db,
    snapshot.id,
  );
  const volume =
    snapshot.volumeTotal === null || snapshot.volumeAvailable === null
      ? null
      : {
          totalBytes: snapshot.volumeTotal,
          availableBytes: snapshot.volumeAvailable,
          purgeableBytes: snapshot.volumePurgeable ?? 0,
        };
  return {
    id: snapshot.id,
    startedAt: snapshot.startedAt,
    takenAt: snapshot.takenAt,
    volume,
    entries: entries.map((entry) => ({
      category: entry.category,
      project: entry.project,
      bytes: entry.bytes,
      reclaimableBytes: entry.reclaimableBytes,
      potentialBytes: entry.potentialBytes,
      status: entry.status,
      note: entry.note,
    })),
    projects: projects.map((project) => ({
      path: project.path,
      worktrees: project.worktrees,
      mergedPrs: project.mergedPrs,
      lastActivity: project.lastActivity,
    })),
    phases: phases.map((phase) => ({
      id: phase.phase,
      durationMs: phase.durationMs,
      status: phase.status,
    })),
    conflicts: conflicts.map((conflict) => ({
      path: conflict.path,
      bytes: conflict.bytes,
      decided: conflict.decided,
      candidates: jsonOf(conflict.candidates),
    })),
    skippedDrivers: skippedDrivers.map(({ driver, reason, label, installed }) => ({
      driver,
      reason,
      label,
      installed,
    })),
    skippedPlaces: skippedPlaces.map(({ path, reason }) => ({ path, reason })),
    machine: machineOf(db, snapshot.machineId),
    tools: toolsOf(db, snapshot.id),
    recentDurations: recentDurations(db),
  };
};

// The newest snapshot's items of one category, the largest first.
const newestItems = (db: Db, category: StepCategory) => {
  const snapshot = db
    .select({ id: tables.measureSnapshot.id, takenAt: tables.measureSnapshot.takenAt })
    .from(tables.measureSnapshot)
    .orderBy(desc(tables.measureSnapshot.id))
    .limit(1)
    .get();
  if (snapshot === undefined) return null;
  const { snapshotId: _snapshot, ...columns } = getTableColumns(tables.measureItem);
  const items = db
    .select(columns)
    .from(tables.measureItem)
    .where(
      and(
        eq(tables.measureItem.snapshotId, snapshot.id),
        eq(tables.measureItem.category, category),
      ),
    )
    .orderBy(desc(tables.measureItem.bytes), tables.measureItem.key)
    .all();
  const claims = db
    .select({
      driver: surveyTables.measureClaim.driver,
      key: surveyTables.measureClaim.key,
      path: surveyTables.measureClaim.path,
      facet: surveyTables.measureClaim.facet,
      bytes: surveyTables.measureClaim.bytes,
      unreadable: surveyTables.measureClaim.unreadable,
      node: surveyTables.measureClaim.node,
    })
    .from(surveyTables.measureClaim)
    .innerJoin(
      surveyTables.measureOwner,
      and(
        eq(surveyTables.measureOwner.snapshotId, surveyTables.measureClaim.snapshotId),
        eq(surveyTables.measureOwner.driver, surveyTables.measureClaim.driver),
        eq(surveyTables.measureOwner.key, surveyTables.measureClaim.key),
      ),
    )
    .where(
      and(
        eq(surveyTables.measureClaim.snapshotId, snapshot.id),
        eq(surveyTables.measureOwner.category, category),
      ),
    )
    .orderBy(desc(surveyTables.measureClaim.bytes), surveyTables.measureClaim.path)
    .all()
    .map((claim) => ({
      owner: `${claim.driver}/${claim.key}`,
      path: claim.path,
      facet: claim.facet,
      bytes: claim.bytes,
      unreadable: claim.unreadable,
      node: claim.node,
    }));
  return {
    snapshot: snapshot.id,
    takenAt: snapshot.takenAt,
    items,
    claims,
    actions: actionsOf(db, snapshot.id, category),
    nodes: nodesOf(db, snapshot.id, category),
  };
};

const decodeItems = decoded(StoredItems, "read measured items");
const decodeRecord = decoded(MeasurementRecord, "read measurement");
const decodeSizes = decodeAll(CachedSize, "read cached sizes");

const upsertSizes = (db: Db, sizes: ReadonlyArray<CachedSize>) =>
  db.transaction((tx) => {
    for (const size of sizes) {
      tx.insert(tables.sizeCache)
        .values(size)
        .onConflictDoUpdate({
          target: tables.sizeCache.path,
          set: { fingerprint: size.fingerprint, bytes: size.bytes, measuredAt: size.measuredAt },
        })
        .run();
    }
  });

export const measureApi = (db: Db) => ({
  recordMeasurement: (measurement: Measurement): Fx<MeasureSnapshotId> =>
    attempt("record measurement", () => insertMeasurement(db, measurement)).pipe(
      Effect.map((id) => MeasureSnapshotId.make(id)),
    ),
  latestMeasurement: attempt("read measurement", () => newestMeasurement(db)).pipe(
    Effect.flatMap((row) => (row === null ? Effect.succeed(null) : decodeRecord(row))),
  ),
  latestItems: (category: StepCategory): Fx<StoredItems | null> =>
    attempt("read measured items", () => newestItems(db, category)).pipe(
      Effect.flatMap((row) => (row === null ? Effect.succeed(null) : decodeItems(row))),
    ),
  cachedSizes: attempt("read cached sizes", () => db.select().from(tables.sizeCache).all()).pipe(
    Effect.flatMap(decodeSizes),
    Effect.map((sizes) => new Map(sizes.map((size) => [size.path, size]))),
  ),
  recordSizes: (sizes: ReadonlyArray<CachedSize>): Fx<void> =>
    attempt("record cached sizes", () => upsertSizes(db, sizes)),
});
