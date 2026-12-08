// Commands started together on a fresh state folder all open the database: the panel asks for the
// status, the measurement and the ignore list at once when it opens. Switching a new database to
// WAL needs it to itself, and SQLite answers a second opener SQLITE_BUSY at once instead of
// waiting; seen as "the database refused to open database: SqliteError: database is locked" in
// the panel (local diagnostics of an e2e run, 2026-12-05). Every command answers: a refusal of
// any kind counts ("the database refused to migrate … CREATE TABLE app_measure" got past a check
// for "locked" alone, e2e 2026-12-06; store-open-concurrent.test.ts states the store's part).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "vitest";

const MAIN = resolve(import.meta.dirname, "../src/main.ts");
const EXAMPLE = resolve(import.meta.dirname, "../config.example.json");

const run = promisify(execFile);

const said = async (home: string, config: string, args: ReadonlyArray<string>) => {
  try {
    await run(process.execPath, [MAIN, ...args, "--json", "--config", config], {
      env: { ...process.env, OCLEAN_HOME: home },
    });
    return "";
  } catch (error) {
    return String((error as { readonly stderr?: unknown }).stderr ?? error);
  }
};

const COMMANDS = [["status"], ["measure", "--latest"], ["status"], ["ignore"]] as const;

test("commands opening a fresh database together all open it", async () => {
  const root = mkdtempSync(join(tmpdir(), "oclean-open-together-"));
  const config = join(root, "config.json");
  copyFileSync(EXAMPLE, config);
  const failed: Array<string> = [];
  for (let round = 0; round < 8; round += 1) {
    const home = mkdtempSync(join(root, "home-"));
    const answers = await Promise.all(COMMANDS.map((args) => said(home, config, args)));
    failed.push(...answers.filter((text) => text !== ""));
  }
  assert.deepEqual(failed, []);
});
