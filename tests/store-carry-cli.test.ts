// After a database of an older migration history is set aside, the archives
// it recorded still restore their repositories: the CLI, confined to a home
// in a temporary folder, finds the old file, starts a fresh one holding its
// archive records, and `keep` restores an archived repository from its
// archive, checked against the hash the old database recorded.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, test } from "vitest";
import Database from "better-sqlite3";

const run = promisify(execFile);
const scratch = mkdtempSync(join(tmpdir(), "store-carry-cli-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const home = join(scratch, "home");
const state = join(scratch, "state");
const workspace = join(home, "Workspace");
const repo = join(workspace, "blog");
const archive = join(home, "Archive", "repos", "Workspace__blog__20261127.tar.zst");

// A repository with one commit, archived with tar and zstd as the program
// archives one, then removed.
const archivedRepository = async () => {
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(home, "Archive", "repos"), { recursive: true });
  writeFileSync(join(repo, "README.md"), "blog\n");
  const git = (...args: ReadonlyArray<string>) => run("git", ["-C", repo, ...args]);
  await git("init", "-q");
  await git("add", ".");
  await git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "one");
  await run("tar", ["--zstd", "-cf", archive, "-C", workspace, "blog"]);
  rmSync(repo, { recursive: true, force: true });
  return createHash("sha256").update(readFileSync(archive)).digest("hex");
};

// The database an older version left: its own migration history, a run, and
// the archive's record.
const oldDatabase = (sha256: string) => {
  mkdirSync(state, { recursive: true });
  const sqlite = new Database(join(state, "cleanup.db"));
  sqlite.exec(`
    CREATE TABLE "__drizzle_migrations" (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric);
    INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES ('an-old-migration', 1);
    CREATE TABLE run (id integer PRIMARY KEY);
    INSERT INTO run VALUES (8);
    CREATE TABLE archive (
      id integer PRIMARY KEY AUTOINCREMENT NOT NULL, file text NOT NULL, repo text NOT NULL,
      sha256 text NOT NULL, bytes integer NOT NULL, created_at integer NOT NULL, origin text NOT NULL,
      run_id integer, step_no integer, deleted_at integer
    );
  `);
  sqlite
    .prepare("INSERT INTO archive VALUES (5, ?, ?, ?, ?, 1000, 'Import', NULL, NULL, NULL)")
    .run(archive, repo, sha256, readFileSync(archive).length);
  sqlite.close();
};

test("keep restores a repository the set-aside database had archived", async () => {
  oldDatabase(await archivedRepository());
  const config = join(scratch, "config.json");
  writeFileSync(config, readFileSync(resolve(import.meta.dirname, "../config.example.json")));
  const main = resolve(import.meta.dirname, "../src/main.ts");
  const said = await run(
    process.execPath,
    [main, "keep", repo, "--for", "1 day", "--config", config],
    { env: { ...process.env, OCLEAN_HOME: home, OCLEAN_STATE: state } },
  );
  assert.match(
    said.stderr,
    /moved to .*cleanup\.db\.old-\d{8}-\d{6} .*its 1 repository archive records/,
  );
  assert.match(said.stdout, /Restored from/);
  assert.equal(readFileSync(join(repo, "README.md"), "utf8"), "blog\n");
  assert.ok(existsSync(join(repo, ".git")));
  assert.ok(existsSync(archive), "a keep for a while keeps the archive");
});
