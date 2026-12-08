// The plugin's watch on config.json: a save, even one that renames a new file
// over the old one, has the CLI read the config (which records it), and the
// change shows in the timestamps live views poll.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
import { Effect } from "effect";
import type { CliOptions } from "../plugin/src/cli.ts";
import { changedTimestamps, configPathOf, watchConfig } from "../plugin/src/server/watch.ts";
import { defaultConfigPath } from "../src/ownFiles.ts";

// A stand-in for the CLI: it logs its arguments and prints what `config` prints.
const fakeCli = (dir: string) => {
  const main = join(dir, "cli.mjs");
  writeFileSync(
    main,
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, process.argv.slice(2).join(" ") + "\\n");
console.log(JSON.stringify({ path: "x", config: null, revision: null }));`,
  );
  return main;
};

// Saves the way an editor does (a new file renamed over the old one) until the
// stand-in CLI has been called, for up to ten seconds: macOS starts a watch
// asynchronously, and while other test files run a first save can come before
// the watch is live.
const saveUntilCalled = async (dir: string, config: string, log: string) => {
  for (let tries = 0; tries < 20 && !existsSync(log); tries++) {
    writeFileSync(join(dir, "config.json.tmp"), '{"edited":true}');
    renameSync(join(dir, "config.json.tmp"), config);
    for (let wait = 0; wait < 10 && !existsSync(log); wait++) await sleep(50);
  }
};

test("the config defaults to the CLI's own default: its checkout's config.json, else the user's", () => {
  const repo = mkdtempSync(join(tmpdir(), "mac-cleanup-watch-default-"));
  try {
    writeFileSync(join(repo, "package.json"), "{}");
    const options = { node: "node", main: join(repo, "dist", "cli.js"), config: undefined };
    assert.equal(configPathOf(options), defaultConfigPath(repo));
    assert.match(configPathOf(options), /\/oclean\/config\.json$/);
    writeFileSync(join(repo, "config.json"), "{}");
    assert.equal(configPathOf(options), join(repo, "config.json"));
    assert.equal(configPathOf({ ...options, config: "/elsewhere/c.json" }), "/elsewhere/c.json");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a save by rename has the CLI read the config, and moves configAt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mac-cleanup-watch-"));
  const config = join(dir, "config.json");
  writeFileSync(config, "{}");
  const options: CliOptions = { node: process.execPath, main: fakeCli(dir), config };
  const log = join(dir, "calls.log");
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const watched = yield* watchConfig(options);
          assert.equal(watched.changedAt(), 0);
          yield* Effect.promise(() => saveUntilCalled(dir, config, log));
          assert.match(readFileSync(log, "utf8"), new RegExp(`^config --json --config ${config}`));
          assert.ok(watched.changedAt() > 0);
          const times = yield* changedTimestamps(dir, config, watched.changedAt());
          assert.ok(times.configAt >= watched.changedAt());
          assert.ok(times.at >= times.configAt);
        }),
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("files other than the config do not count as a change", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mac-cleanup-watch-"));
  const config = join(dir, "config.json");
  const options: CliOptions = { node: process.execPath, main: fakeCli(dir), config };
  try {
    const changedAt = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const watched = yield* watchConfig(options);
          writeFileSync(join(dir, "notes.txt"), "hello");
          yield* Effect.promise(() => sleep(300));
          return watched.changedAt();
        }),
      ),
    );
    assert.equal(changedAt, 0);
    assert.equal(existsSync(join(dir, "calls.log")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
