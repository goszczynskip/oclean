import { and, eq, isNull } from "drizzle-orm";
import { Effect } from "effect";
import type { AbsolutePath, EpochSeconds } from "../domain/primitives.ts";
import { AppMeasure, ArchiveRecord, type NewArchive } from "../domain/records.ts";
import { attempt, decodeAll } from "./attempt.ts";
import type { Db } from "./db.ts";
import * as tables from "./schema.ts";

const presentArchiveRows = (db: Db) =>
  db.select().from(tables.archive).where(isNull(tables.archive.deletedAt)).all();

const insertArchive = (db: Db, archive: NewArchive) => {
  const origin =
    archive.origin._tag === "Step"
      ? {
          origin: "Step",
          runId: archive.origin.runId,
          stepNo: archive.origin.stepNo,
        }
      : { origin: "Import", runId: null, stepNo: null };
  db.insert(tables.archive)
    .values({
      file: archive.file,
      repo: archive.repo,
      sha256: archive.sha256,
      bytes: archive.bytes,
      createdAt: archive.createdAt,
      ...origin,
    })
    .run();
};

const markArchiveDeleted = (db: Db, file: string, at: number) =>
  db
    .update(tables.archive)
    .set({ deletedAt: at })
    .where(and(eq(tables.archive.file, file), isNull(tables.archive.deletedAt)))
    .run().changes === 1;

interface NewAppMeasure {
  readonly path: string;
  readonly bundleId: string;
  readonly modified: number;
  readonly bytes: number;
  readonly icon: string | null;
}

const appMeasureRows = (db: Db) => db.select().from(tables.appMeasure).all();

const upsertAppMeasure = (db: Db, measure: NewAppMeasure) =>
  db
    .insert(tables.appMeasure)
    .values(measure)
    .onConflictDoUpdate({
      target: tables.appMeasure.path,
      set: {
        bundleId: measure.bundleId,
        modified: measure.modified,
        bytes: measure.bytes,
        icon: measure.icon,
      },
    })
    .run();

const archiveOf = (row: typeof tables.archive.$inferSelect) => ({
  ...row,
  origin:
    row.origin === "Step"
      ? { _tag: "Step", runId: row.runId, stepNo: row.stepNo }
      : { _tag: "Import" },
});

export const keptApi = (db: Db) => ({
  presentArchives: attempt("read archives", () => presentArchiveRows(db)).pipe(
    Effect.map((rows) => rows.map((row) => archiveOf(row))),
    Effect.flatMap(decodeAll(ArchiveRecord, "read archives")),
    Effect.map((archives) => new Map(archives.map((archive) => [archive.repo, archive]))),
  ),
  addArchive: (archive: NewArchive) => attempt("add archive", () => insertArchive(db, archive)),
  deleteArchive: (file: AbsolutePath, at: EpochSeconds) =>
    attempt("delete archive", () => markArchiveDeleted(db, file, at)),
  appMeasures: attempt("read app measures", () => appMeasureRows(db)).pipe(
    Effect.flatMap(decodeAll(AppMeasure, "read app measures")),
    Effect.map((measures) => new Map(measures.map((measure) => [measure.path, measure]))),
  ),
  recordAppMeasure: (measure: AppMeasure) =>
    attempt("record app measure", () => void upsertAppMeasure(db, measure)),
});
