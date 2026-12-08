// A file whose migration history this program does not know (made before the baseline squash, or by
// anything else) is never upgraded in place: it is set aside under a timestamped name and a fresh
// database starts (carryArchives.ts). Read-only refuses such a file instead.
import { existsSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { Clock, Console, Effect, Schema } from "effect";
import { StoreError } from "../errors.ts";
import { attempt, decodeAll } from "./attempt.ts";
import { freshWithArchives, oldArchives } from "./carryArchives.ts";
import { whileLocked } from "./folderLock.ts";
import { migrationsFolder } from "./migrated.ts";

// What to do with a file of another history: set it aside, or refuse it.
export type OnForeignHistory = "SetAside" | "Refuse";

// Empty: no table in it yet. Ours: every migration it records is one of
// drizzle/. Foreign: anything else.
export type History = "Empty" | "Ours" | "Foreign";

const MIGRATIONS = "__drizzle_migrations";

const TableRow = Schema.Struct({ name: Schema.String });
const AppliedRow = Schema.Struct({ hash: Schema.String });

const readRows = (file: string) =>
  attempt("read the migration history", () => {
    const sqlite = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const tables: ReadonlyArray<unknown> = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all();
      const recorded = tables.some((row) => (row as { name?: unknown }).name === MIGRATIONS);
      const applied: ReadonlyArray<unknown> = recorded
        ? sqlite.prepare(`SELECT hash FROM "${MIGRATIONS}"`).all()
        : [];
      return { tables, applied };
    } finally {
      sqlite.close();
    }
  });

// The history of the database at `file`, which exists.
export const historyOf = (file: string, folder: string) =>
  Effect.gen(function* () {
    const rows = yield* readRows(file);
    const tables = yield* decodeAll(TableRow, "read the database's tables")(rows.tables);
    if (tables.length === 0) return "Empty" satisfies History;
    const applied = yield* decodeAll(AppliedRow, "read the migration history")(rows.applied);
    const known = yield* attempt("read drizzle/", () =>
      readMigrationFiles({ migrationsFolder: folder }).map((migration) => migration.hash),
    );
    const ours =
      tables.some((table) => table.name === MIGRATIONS) &&
      applied.every((row) => known.includes(row.hash));
    return (ours ? "Ours" : "Foreign") satisfies History;
  });

const pad = (value: number) => String(value).padStart(2, "0");

// 2026-12-04 11:30:00 UTC is 20261204-113000.
const stampOf = (millis: number) => {
  const at = new Date(millis);
  const day = `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}`;
  return `${day}-${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}`;
};

// SQLite's own files beside the database go with it, so the set-aside copy
// opens with what its write-ahead log still held.
const SIDE_FILES = ["", "-wal", "-shm"];

const moveAside = (file: string, aside: string, fresh: string) =>
  attempt("set the old database aside", () => {
    for (const suffix of SIDE_FILES) {
      if (existsSync(`${file}${suffix}`)) renameSync(`${file}${suffix}`, `${aside}${suffix}`);
    }
    renameSync(fresh, file);
  });

// Builds a fresh database at `<file>.new-<UTC stamp>` holding the old one's
// repository archives (carryArchives.ts), then moves `file` to
// `<file>.old-<stamp>` and the fresh one into its place. Until the fresh one
// is whole, `file` stays as it was, so a failure is tried again on the next
// start. Returns where the old file went.
const setAside = (file: string) =>
  Effect.gen(function* () {
    const stamp = stampOf(yield* Clock.currentTimeMillis);
    const aside = `${file}.old-${stamp}`;
    const fresh = `${file}.new-${stamp}`;
    if (yield* attempt("look for an earlier set-aside", () => existsSync(aside))) {
      return yield* new StoreError({
        operation: "set the old database aside",
        message: `${aside} already exists`,
      });
    }
    const archives = yield* oldArchives(file);
    yield* freshWithArchives(fresh, archives);
    yield* moveAside(file, aside, fresh);
    yield* Console.error(
      `cleanup: ${file} has a migration history this version does not have; it was moved to ${aside} and a fresh database starts, holding its ${archives.length} repository archive records`,
    );
    return aside;
  });

// Makes the database at `file` one this program can migrate: a missing or
// empty file, or one of its own history, stays; another is set aside or
// refused. Returns where a set-aside file went, or null. Processes opening
// `file` together read its history one at a time, with its folder locked
// (folderLock.ts), so the one that sets a file aside has put the fresh one in
// its place before the next reads it: that one finds this history and opens
// it, never setting aside a database another process just started.
export const ownHistory = (file: string, on: OnForeignHistory) =>
  file === ":memory:" ? Effect.succeed(null) : whileLocked(dirname(file), decided(file, on));

const decided = (file: string, on: OnForeignHistory) =>
  Effect.gen(function* () {
    if (!existsSync(file)) return null;
    const history = yield* historyOf(file, migrationsFolder);
    if (history !== "Foreign") return null;
    if (on === "Refuse") {
      return yield* new StoreError({
        operation: "open database",
        message: `${file} has a migration history this version does not have; it is read-only here, so it was left as it is (opened once, not read-only, it is set aside and a fresh database starts)`,
      });
    }
    return yield* setAside(file);
  });
