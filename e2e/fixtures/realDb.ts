// Copied with sqlite3's backup, the source opened as immutable (no lock, no -wal or -shm beside it:
// SQLite only reads its bytes). The copy is migrated as the program migrates what it opens (a copy
// of another history is left as it is), so its newest config revision is in the shape this version
// reads; the plugin then runs read-only on it. The real database is only read, never written.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { Effect } from "effect";
import { historyOf } from "../../src/store/history.ts";
import { migrated, migrationsFolder } from "../../src/store/migrated.ts";
import type { PluginPlace } from "../support/app.ts";

const run = promisify(execFile);

export const REAL_DATABASE = join(homedir(), ".local", "state", "mac-cleanup", "cleanup.db");

const sqlite = (database: string, ...args: ReadonlyArray<string>) =>
  run("/usr/bin/sqlite3", [database, ...args], { maxBuffer: 16 << 20 });

// The real database as SQLite opens a file nobody changes.
const immutable = (path: string) => `file:${encodeURI(path)}?immutable=1`;

// The copy and its config under `root`; null when there is no real database.
export const copyRealDatabase = async (root: string): Promise<PluginPlace | null> => {
  if (!existsSync(REAL_DATABASE)) return null;
  const state = join(root, "state");
  await mkdir(state, { recursive: true });
  const copy = join(state, "cleanup.db");
  await sqlite(immutable(REAL_DATABASE), `.backup '${copy.replaceAll("'", "''")}'`);
  if ((await Effect.runPromise(historyOf(copy, migrationsFolder))) === "Ours") {
    const opened = new Database(copy);
    try {
      await Effect.runPromise(migrated(opened));
    } finally {
      opened.close();
    }
  }
  const { stdout } = await sqlite(
    copy,
    "select body from config_revision order by id desc limit 1;",
  );
  const config = join(root, "config.json");
  await writeFile(config, stdout.trim() === "" ? "{}" : stdout);
  return { config, state, readOnly: true };
};
