// Processes opening one database together: the panel starts several commands at once, and on a
// new install the first of them find no database. Every one opens it, the database is migrated
// once, and a file is set aside only when it really is of another history, once. Seen before
// this held: "the database refused to migrate … CREATE TABLE app_measure" in the panel's first
// status read on a fresh fixture database (e2e, 2026-12-06): a second process ran the baseline
// again on the database the first had just migrated.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, test } from "vitest";
import { macOnly } from "./support/macOnly.ts";
import Database from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";

const OPENER = resolve(import.meta.dirname, "support/openStoreAt.ts");
const MIGRATIONS = readMigrationFiles({
  migrationsFolder: resolve(import.meta.dirname, "../drizzle"),
});
const run = promisify(execFile);

const scratch = mkdtempSync(join(tmpdir(), "store-open-concurrent-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let folders = 0;
const freshFolder = () => {
  folders += 1;
  const folder = join(scratch, `db-${folders}`);
  mkdirSync(folder, { recursive: true });
  return { folder, file: join(folder, "cleanup.db") };
};

// Processes opening a database together, and rounds of them: OCLEAN_RACE_ROUNDS raises the
// rounds to measure how often a race is lost.
const PROCESSES = 8;
const ROUNDS = Number(process.env["OCLEAN_RACE_ROUNDS"] ?? "2");

// What each of `PROCESSES` processes, started together, said opening `file`.
const openTogether = async (file: string) => {
  // Every process starts before this, so they leave their wait at once.
  const at = Date.now() + 1500;
  const answers = await Promise.all(
    Array.from({ length: PROCESSES }, () =>
      run(process.execPath, [OPENER, file, String(at)]).then(({ stdout }) => stdout, String),
    ),
  );
  return answers.filter((answer) => answer !== "opened");
};

type Row = Readonly<Record<string, unknown>>;

const query = (file: string, sql: string): ReadonlyArray<Row> => {
  const sqlite = new Database(file, { readonly: true });
  const rows = sqlite.prepare(sql).all() as ReadonlyArray<Row>;
  sqlite.close();
  return rows;
};

// Every migration recorded once, in order.
const assertMigratedOnce = (file: string) =>
  assert.deepEqual(
    query(file, `SELECT hash FROM "__drizzle_migrations" ORDER BY id`).map((row) => row["hash"]),
    MIGRATIONS.map((migration) => migration.hash),
  );

const besides = (folder: string) =>
  readdirSync(folder).filter((name) => !/^cleanup\.db(-wal|-shm)?$/u.test(name));

// A database of this history as an older version left it: its first `applied` migrations, and a
// machine it saw.
const writeOlder = (file: string, applied: number) => {
  const sqlite = new Database(file);
  sqlite.exec(
    `CREATE TABLE "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`,
  );
  for (const migration of MIGRATIONS.slice(0, applied)) {
    for (const statement of migration.sql) sqlite.exec(statement);
    sqlite
      .prepare(`INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)`)
      .run(migration.hash, migration.folderMillis);
  }
  sqlite.exec("INSERT INTO machine VALUES ('m-1', 'old Mac', 1000)");
  sqlite.close();
};

// A database of another history: a migration this version never had, and one archive record.
const writeForeign = (file: string) => {
  const sqlite = new Database(file);
  sqlite.exec(`
    CREATE TABLE "__drizzle_migrations" (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric);
    INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES ('an-old-migration', 1);
    CREATE TABLE archive (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL, file text NOT NULL, repo text NOT NULL,
      sha256 text NOT NULL, bytes integer NOT NULL, created_at integer NOT NULL, origin text NOT NULL,
      run_id integer, step_no integer, deleted_at integer
    );
    INSERT INTO archive VALUES (3, '/a/blog.tar.zst', '/w/blog', '${"a".repeat(64)}', 120, 1000, 'Import', NULL, NULL, NULL);
  `);
  sqlite.close();
};

const rounds = Array.from({ length: ROUNDS }, (_, round) => round + 1);

describe("processes opening one database together", () => {
  test.each(rounds)("a new database: all open it, migrated once (round %i)", async () => {
    const { folder, file } = freshFolder();
    assert.deepEqual(await openTogether(file), []);
    assertMigratedOnce(file);
    assert.deepEqual(besides(folder), []);
  });

  test.each(rounds)(
    "an older version's database: all open it, upgraded in place once (round %i)",
    async () => {
      const { folder, file } = freshFolder();
      writeOlder(file, 1);
      assert.deepEqual(await openTogether(file), []);
      assertMigratedOnce(file);
      assert.deepEqual(query(file, "SELECT id, label FROM machine"), [
        { id: "m-1", label: "old Mac" },
      ]);
      assert.deepEqual(besides(folder), []);
    },
  );

  // Setting aside runs under folderLock.ts, the folder's O_EXLOCK; the two cases above need only
  // SQLite's own lock, which holds everywhere.
  macOnly("setting aside holds the folder with open(2)'s O_EXLOCK, which Linux does not have").each(
    rounds,
  )(
    "a database of another history: all open the fresh one, set aside once (round %i)",
    async () => {
      const { folder, file } = freshFolder();
      writeForeign(file);
      assert.deepEqual(await openTogether(file), []);
      assertMigratedOnce(file);
      const aside = besides(folder);
      assert.equal(aside.length, 1, aside.join(", "));
      assert.match(aside[0] ?? "", /^cleanup\.db\.old-\d{8}-\d{6}$/u);
      assert.deepEqual(
        query(join(folder, aside[0] ?? ""), `SELECT hash FROM "__drizzle_migrations"`),
        [{ hash: "an-old-migration" }],
        "what was set aside is the old file, not a fresh one",
      );
      assert.deepEqual(query(file, "SELECT id, repo FROM archive"), [{ id: 3, repo: "/w/blog" }]);
    },
  );
});

// A process that finds another one migrating waits for it, then opens what it migrated as it is.
test("a database another connection is migrating is opened once that commits, not migrated again", async () => {
  const { file } = freshFolder();
  const other = new Database(file);
  other.pragma("journal_mode = WAL");
  // drizzle's migrator records its table before it begins.
  other.exec(
    `CREATE TABLE "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`,
  );
  other.exec("BEGIN IMMEDIATE");
  for (const migration of MIGRATIONS) {
    for (const statement of migration.sql) other.exec(statement);
    other
      .prepare(`INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)`)
      .run(migration.hash, migration.folderMillis);
  }
  const opener = spawn(process.execPath, [OPENER, file, "0"]);
  let said = "";
  opener.stdout.on("data", (chunk: Buffer) => {
    said += chunk.toString();
  });
  const ended = new Promise<void>((done) => {
    opener.on("close", () => done());
  });
  // Long enough for the opener to start and reach the database, well inside SQLite's busy wait.
  await new Promise((done) => {
    setTimeout(done, 1500);
  });
  other.exec("COMMIT");
  other.close();
  await ended;
  assert.equal(said, "opened");
  assertMigratedOnce(file);
});
