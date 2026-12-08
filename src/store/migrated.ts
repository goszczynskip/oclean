import { join } from "node:path";
import type Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { packageRoot } from "../ownFiles.ts";
import { attempt } from "./attempt.ts";
import * as tables from "./schema.ts";
import * as surveyTables from "./schemaSurvey.ts";

export const migrationsFolder = join(packageRoot, "drizzle");

// drizzle's table of applied migrations, as its own migrator writes it.
const MIGRATIONS = `"__drizzle_migrations"`;

// Reading what is applied and applying the rest are one BEGIN IMMEDIATE transaction, so processes
// opening one database together migrate it once: the others wait for the write lock, then find
// every migration applied. drizzle's own migrator reads what is applied before it takes the lock,
// and a second process started on a new database ran the baseline again and failed on its first
// CREATE TABLE ("refused to migrate … CREATE TABLE app_measure", the panel's first reads, e2e
// 2026-12-06). A migration is applied when it is newer than the newest one recorded, as drizzle's
// migrator decides. Migrations rebuild tables that others refer to, and SQLite ignores turning
// foreign keys off inside a transaction, so they are off while migrating and the references are
// checked before the commit: a broken one rolls the migration back.
const applyPending = (sqlite: Database.Database) => {
  sqlite.exec(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`,
  );
  const newest: unknown = sqlite
    .prepare(`SELECT created_at FROM ${MIGRATIONS} ORDER BY created_at DESC LIMIT 1`)
    .pluck()
    .get();
  const record = sqlite.prepare(`INSERT INTO ${MIGRATIONS} (hash, created_at) VALUES (?, ?)`);
  for (const migration of readMigrationFiles({ migrationsFolder })) {
    if (newest !== undefined && Number(newest) >= migration.folderMillis) continue;
    for (const statement of migration.sql) sqlite.exec(statement);
    record.run(migration.hash, migration.folderMillis);
  }
  return sqlite.pragma("foreign_key_check") as ReadonlyArray<unknown>;
};

export const migrated = (sqlite: Database.Database) =>
  attempt("migrate the database", () => {
    sqlite.pragma("foreign_keys = OFF");
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const broken = applyPending(sqlite);
      if (broken.length > 0) throw new Error(`broken references: ${JSON.stringify(broken)}`);
      sqlite.exec("COMMIT");
    } catch (error) {
      // Rolled back before attempt.ts tries again, so a retry begins anew.
      if (sqlite.inTransaction) sqlite.exec("ROLLBACK");
      throw error;
    }
    sqlite.pragma("foreign_keys = ON");
    return drizzle(sqlite, { schema: { ...tables, ...surveyTables } });
  });
