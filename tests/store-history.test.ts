// The database's one baseline migration and what happens to a file of
// another history. A fresh database has every table, column and CHECK of
// schema.ts (the CHECKs derived from machine.ts among them). A file of a
// migration history this version does not have (made before the squash, or
// by anything else) is never upgraded: it is set aside whole, under a
// timestamped name, said on stderr, and a fresh database starts; read-only,
// it is refused and left as it is. A file of this history is opened as it is.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, test } from "vitest";
import Database from "better-sqlite3";
import { getTableConfig, SQLiteSyncDialect, SQLiteTable } from "drizzle-orm/sqlite-core";
import { Console, Effect, Exit } from "effect";
import { Store } from "../src/store/Store.ts";
import type { OnForeignHistory } from "../src/store/history.ts";
import * as tables from "../src/store/schema.ts";
import * as surveyTables from "../src/store/schemaSurvey.ts";

const scratch = mkdtempSync(join(tmpdir(), "store-history-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let folders = 0;
const freshFolder = () => {
  folders += 1;
  const folder = join(scratch, `db-${folders}`);
  return { folder, file: join(folder, "cleanup.db") };
};

// Opens the store at `file` (and closes it), with stderr captured; its exit
// holds the present archives, by repository, as `keep` reads them.
const openStore = async (file: string, onForeign: OnForeignHistory = "SetAside") => {
  const said: Array<string> = [];
  const console = {
    ...globalThis.console,
    error: (...args: ReadonlyArray<unknown>) => said.push(args.join(" ")),
  };
  const exit = await Effect.runPromiseExit(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test's entry point.
    Effect.provide(
      Effect.flatMap(Effect.service(Store), (store) => store.presentArchives),
      Store.layer(file, onForeign),
    ).pipe(Effect.provideService(Console.Console, console)),
  );
  return { exit, said };
};

type Row = Readonly<Record<string, unknown>>;

const query = (file: string, sql: string): ReadonlyArray<Row> => {
  const sqlite = new Database(file, { readonly: true });
  const rows = sqlite.prepare(sql).all() as ReadonlyArray<Row>;
  sqlite.close();
  return rows;
};

const tableSql = (file: string) =>
  new Map(
    query(
      file,
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    ).map((row) => [String(row["name"]), String(row["sql"])]),
  );

const columnsOf = (file: string, table: string) =>
  query(file, `SELECT name FROM pragma_table_info('${table}')`)
    .map((column) => String(column["name"]))
    .toSorted();

const squeezed = (sql: string) => sql.replaceAll(/[\s`"]/g, "");

const SHA = "a".repeat(64);

// The archive table as the migrations before the baseline left it, foreign
// keys off as such a file is read.
const OLD_ARCHIVE = `
  CREATE TABLE archive (
    id integer PRIMARY KEY AUTOINCREMENT NOT NULL, file text NOT NULL, repo text NOT NULL,
    sha256 text NOT NULL, bytes integer NOT NULL, created_at integer NOT NULL, origin text NOT NULL,
    run_id integer, step_no integer, deleted_at integer
  );`;

// What an old database records of its archives: one imported, one an
// Archive step made, one deleted since.
const OLD_ARCHIVES = `
  INSERT INTO archive VALUES (3, '/a/blog__20261127.tar.zst', '/w/blog', '${SHA}', 120, 1000, 'Import', NULL, NULL, NULL);
  INSERT INTO archive VALUES (7, '/a/shop__20261128.tar.zst', '/w/shop', '${SHA}', 340, 2000, 'Step', 8, 2, NULL);
  INSERT INTO archive VALUES (9, '/a/blog__20261101.tar.zst', '/w/blog', '${SHA}', 90, 500, 'Import', NULL, NULL, 900);`;

// A database of another history: a migration this version never had, a
// table of its own with a row, and `archives`.
const writeForeign = (folder: string, file: string, archives = OLD_ARCHIVE + OLD_ARCHIVES) => {
  mkdirSync(folder, { recursive: true });
  const sqlite = new Database(file);
  sqlite.exec(`
    CREATE TABLE "__drizzle_migrations" (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric);
    INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES ('an-old-migration', 1);
    CREATE TABLE run (id integer PRIMARY KEY);
    INSERT INTO run VALUES (8);
    ${archives}
  `);
  sqlite.close();
};

const setAsideIn = (folder: string) =>
  readdirSync(folder).filter((name) => /^cleanup\.db\.old-\d{8}-\d{6}$/.test(name));

describe("the baseline", () => {
  test("a fresh database has every table, column and CHECK of the schema", async () => {
    const { file } = freshFolder();
    const { exit, said } = await openStore(file);
    assert.ok(Exit.isSuccess(exit));
    assert.deepEqual(said, []);
    const stored = tableSql(file);
    const declared = [...Object.values(tables), ...Object.values(surveyTables)]
      .filter((value) => value instanceof SQLiteTable)
      .map((table) => getTableConfig(table));
    assert.deepEqual(
      [...stored.keys()].filter((name) => name !== "__drizzle_migrations").toSorted(),
      declared.map((table) => table.name).toSorted(),
    );
    const dialect = new SQLiteSyncDialect();
    for (const table of declared) {
      assert.deepEqual(
        columnsOf(file, table.name),
        table.columns.map((column) => column.name).toSorted(),
        `${table.name}'s columns`,
      );
      const sql = squeezed(stored.get(table.name) ?? "");
      for (const check of table.checks) {
        const body = squeezed(dialect.sqlToQuery(check.value).sql);
        assert.ok(
          sql.includes(`CONSTRAINT${check.name}CHECK(${body})`),
          `${table.name}: ${check.name}`,
        );
      }
    }
  });
});

describe("a database of another migration history", () => {
  test("is set aside whole under a timestamped name, said on stderr, and a fresh one starts with its archives", async () => {
    const { folder, file } = freshFolder();
    writeForeign(folder, file);
    const { exit, said } = await openStore(file);
    assert.ok(Exit.isSuccess(exit));
    const aside = setAsideIn(folder);
    assert.equal(aside.length, 1);
    const old = join(folder, aside[0] ?? "");
    assert.deepEqual(query(old, "SELECT id FROM run"), [{ id: 8 }]);
    assert.equal(query(old, "SELECT id FROM archive").length, 3);
    assert.equal(said.length, 1);
    assert.ok(said[0]?.includes(file) && said[0].includes(old), said[0]);
    assert.match(said[0] ?? "", /its 3 repository archive records/);
    assert.ok(tableSql(file).has("step"));
    assert.deepEqual(query(file, "SELECT * FROM run"), []);
    assert.deepEqual(
      readdirSync(folder).filter((name) => name.includes(".new-")),
      [],
      "no half-built database is left",
    );
    // Every row, exactly; the step's run is not carried, so its row is an Import.
    assert.deepEqual(query(file, "SELECT * FROM archive ORDER BY id"), [
      {
        id: 3,
        file: "/a/blog__20261127.tar.zst",
        repo: "/w/blog",
        sha256: SHA,
        bytes: 120,
        created_at: 1000,
        origin: "Import",
        run_id: null,
        step_no: null,
        deleted_at: null,
      },
      {
        id: 7,
        file: "/a/shop__20261128.tar.zst",
        repo: "/w/shop",
        sha256: SHA,
        bytes: 340,
        created_at: 2000,
        origin: "Import",
        run_id: null,
        step_no: null,
        deleted_at: null,
      },
      {
        id: 9,
        file: "/a/blog__20261101.tar.zst",
        repo: "/w/blog",
        sha256: SHA,
        bytes: 90,
        created_at: 500,
        origin: "Import",
        run_id: null,
        step_no: null,
        deleted_at: 900,
      },
    ]);
    // What keep restores from and the archives driver lists: the present ones.
    assert.ok(Exit.isSuccess(exit));
    assert.deepEqual(
      [...exit.value.values()].map((archive) => [archive.repo, archive.file, archive.origin._tag]),
      [
        ["/w/blog", "/a/blog__20261127.tar.zst", "Import"],
        ["/w/shop", "/a/shop__20261128.tar.zst", "Import"],
      ],
    );
  });

  test("without an archive table, a fresh one starts with none", async () => {
    const { folder, file } = freshFolder();
    writeForeign(folder, file, "");
    const { exit, said } = await openStore(file);
    assert.ok(Exit.isSuccess(exit));
    assert.equal(exit.value.size, 0);
    assert.equal(setAsideIn(folder).length, 1);
    assert.match(said[0] ?? "", /its 0 repository archive records/);
  });

  test("whose archives do not read is left in place, nothing set aside, and tried again", async () => {
    const { folder, file } = freshFolder();
    writeForeign(
      folder,
      file,
      `${OLD_ARCHIVE} INSERT INTO archive VALUES (1, 'relative.tar.zst', '/w/x', '${SHA}', 1, 1, 'Import', NULL, NULL, NULL);`,
    );
    const first = await openStore(file);
    assert.ok(Exit.isFailure(first.exit));
    assert.deepEqual(first.said, []);
    assert.deepEqual(readdirSync(folder), ["cleanup.db"]);
    assert.deepEqual(query(file, "SELECT id FROM run"), [{ id: 8 }]);
    const again = await openStore(file);
    assert.ok(Exit.isFailure(again.exit));
    assert.deepEqual(readdirSync(folder), ["cleanup.db"]);
  });

  test("read-only, is refused and left as it is", async () => {
    const { folder, file } = freshFolder();
    writeForeign(folder, file);
    const { exit, said } = await openStore(file, "Refuse");
    assert.ok(Exit.isFailure(exit));
    assert.match(String(exit.cause), /migration history this version does not have/);
    assert.deepEqual(said, []);
    assert.deepEqual(readdirSync(folder), ["cleanup.db"]);
    assert.ok(!tableSql(file).has("step"));
  });
});

test("a database of this history is opened as it is, read-only too", async () => {
  const { folder, file } = freshFolder();
  assert.ok(Exit.isSuccess((await openStore(file)).exit));
  const sqlite = new Database(file);
  sqlite.exec("INSERT INTO machine (id, label, first_seen_at) VALUES ('mac:KEPT', 'kept', 1)");
  sqlite.close();
  for (const onForeign of ["SetAside", "Refuse"] as const) {
    const { exit, said } = await openStore(file, onForeign);
    assert.ok(Exit.isSuccess(exit));
    assert.deepEqual(said, []);
  }
  assert.deepEqual(query(file, "SELECT id FROM machine"), [{ id: "mac:KEPT" }]);
  assert.ok(readdirSync(folder).every((name) => !name.includes(".old-")));
  assert.ok(existsSync(file));
});
