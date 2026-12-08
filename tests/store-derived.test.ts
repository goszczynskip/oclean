// Every fact is stored once: what can be derived from the stored facts has no
// column. A run's status and progress come from its steps, a step's safety
// and category from its spec, a hold's being active from its `until` and
// `released_at`, a repository's last `git gc` from the runs, an app's being
// new from when it was first measured. Read from drizzle's own description of
// the tables, so a column added under any property name is seen.
import assert from "node:assert/strict";
import { is } from "drizzle-orm";
import { getTableConfig, integer, SQLiteTable, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { describe, test } from "vitest";
import * as tables from "../src/store/schema.ts";
import * as surveyTables from "../src/store/schemaSurvey.ts";

// Derived wherever they would appear.
const DERIVED_ANYWHERE: ReadonlyArray<string> = ["is_new", "last_gc", "last_gc_at", "progress"];

// Derived for one table (an entry's `status` in a measurement is a recorded
// fact; a run's is not).
const DERIVED_IN: Readonly<Record<string, ReadonlyArray<string>>> = {
  run: ["status", "state", "finished_at", "done", "outcome", "freed_bytes"],
  step: ["safety", "category", "status", "risk"],
  hold: ["active", "expired"],
  archive: ["last_gc", "restored"],
  app_measure: ["is_new", "first_seen_at"],
};

const isTable = (value: unknown): value is SQLiteTable => is(value, SQLiteTable);

const derivedColumns = (table: SQLiteTable): ReadonlyArray<string> => {
  const { name, columns } = getTableConfig(table);
  const derived = new Set([...DERIVED_ANYWHERE, ...(DERIVED_IN[name] ?? [])]);
  return columns
    .filter((column) => derived.has(column.name))
    .map((column) => `${name}.${column.name}`);
};

const storedTables = [...Object.values(tables), ...Object.values(surveyTables)].filter((value) =>
  isTable(value),
);

describe("the database stores each fact once", () => {
  test("no table has a column for what is derived", () => {
    assert.deepEqual(
      storedTables.flatMap((table) => derivedColumns(table)),
      [],
      "derive these from the stored facts instead of storing them",
    );
  });

  test("sees every table the schema defines", () => {
    const names = new Set(storedTables.map((table) => getTableConfig(table).name));
    for (const name of Object.keys(DERIVED_IN)) assert.ok(names.has(name), name);
  });

  test("refuses a run that stores its status, and an app that stores being new", () => {
    const run = sqliteTable("run", {
      id: integer("id").primaryKey(),
      runStatus: text("status").notNull(),
    });
    assert.deepEqual(derivedColumns(run), ["run.status"]);
    const app = sqliteTable("app_measure", { path: text("path"), fresh: integer("is_new") });
    assert.deepEqual(derivedColumns(app), ["app_measure.is_new"]);
    const phase = sqliteTable("measure_phase", { status: text("status") });
    assert.deepEqual(derivedColumns(phase), []);
  });
});
