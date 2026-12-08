// The archive record is the only link from an archive file to the repository it restores, so it is
// the one thing an older database passes on to the fresh one (history.ts). Runs are not carried.
import { existsSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import { Effect, Schema } from "effect";
import { AbsolutePath, Bytes, EpochSeconds, Sha256Hex } from "../domain/primitives.ts";
import { attempt, decodeAll } from "./attempt.ts";
import { migrated } from "./migrated.ts";
import * as tables from "./schema.ts";

type Migrated = Effect.Success<ReturnType<typeof migrated>>;

const CarriedArchive = Schema.Struct({
  id: Schema.Int,
  file: AbsolutePath,
  repo: AbsolutePath,
  sha256: Sha256Hex,
  bytes: Bytes,
  createdAt: EpochSeconds,
  deletedAt: Schema.NullOr(EpochSeconds),
});
type Carried = typeof CarriedArchive.Type;

const hasArchiveTable = (sqlite: Database.Database) =>
  sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'archive'").get() !==
  undefined;

const archiveRows = (file: string) =>
  attempt("read the old database's archives", () => {
    const sqlite = new Database(file, { readonly: true, fileMustExist: true });
    try {
      if (!hasArchiveTable(sqlite)) return [];
      const rows: ReadonlyArray<unknown> = sqlite
        .prepare(
          "SELECT id, file, repo, sha256, bytes, created_at AS createdAt, deleted_at AS deletedAt FROM archive ORDER BY id",
        )
        .all();
      return rows;
    } finally {
      sqlite.close();
    }
  });

// The archive rows of the database at `file`, decoded; none when it has no
// archive table.
export const oldArchives = (file: string) =>
  archiveRows(file).pipe(
    Effect.flatMap(decodeAll(CarriedArchive, "read the old database's archives")),
  );

const insertAll = (sqlite: Database.Database, db: Migrated, archives: ReadonlyArray<Carried>) =>
  attempt("carry the old archives into the fresh database", () => {
    sqlite.transaction(() => {
      for (const archive of archives) {
        db.insert(tables.archive)
          .values({ ...archive, origin: "Import", runId: null, stepNo: null })
          .run();
      }
    })();
  });

const build = (file: string, archives: ReadonlyArray<Carried>) =>
  Effect.acquireUseRelease(
    attempt("create the fresh database", () => new Database(file)),
    (sqlite) => migrated(sqlite).pipe(Effect.flatMap((db) => insertAll(sqlite, db, archives))),
    (sqlite) => Effect.sync(() => sqlite.close()),
  );

const removeAt = (file: string) =>
  Effect.sync(() => {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      rmSync(`${file}${suffix}`, { force: true });
    }
  });

// A new database at `file`, which must not exist, migrated and holding
// `archives`, inserted in one transaction; nothing is left at `file` when it
// fails.
export const freshWithArchives = (file: string, archives: ReadonlyArray<Carried>) =>
  attempt("start a fresh database with the old archives", () => {
    if (existsSync(file)) throw new Error(`${file} already exists`);
  }).pipe(Effect.andThen(build(file, archives).pipe(Effect.onError(() => removeAt(file)))));
