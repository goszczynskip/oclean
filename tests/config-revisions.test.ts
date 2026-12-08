// Config revisions: every version of config.json the program acted on is in
// the store, a run remembers the one it was planned on, and a run left open
// while the config changes follows the new config step by step: a step the new
// config protects is not acted on, the others are.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "vitest";
import { ALL } from "../src/domain/records.ts";
import { Effect } from "effect";
import { live } from "../src/cli/layers.ts";
import type { ConfigFile } from "../src/domain/configFile.ts";
import { configDiff, formatConfigChange } from "../src/domain/configDiff.ts";
import { BundleId, EpochSeconds } from "../src/domain/primitives.ts";
import { Store } from "../src/store/Store.ts";
import { applyNew, type Report } from "../src/workflows/apply.ts";
import { continueRun } from "../src/workflows/consent.ts";
import { scan } from "../src/workflows/scan.ts";
import { status } from "../src/workflows/status.ts";
import { viewRun } from "../src/workflows/views.ts";
import { configFile, makeWorld, START, WORKSPACE } from "./support/world.ts";
import { inStore } from "./support/store.ts";
import { deciding } from "./support/decisions.ts";

const quiet: Report = { _tag: "Quiet" };

const latestRevision = Effect.gen(function* () {
  return yield* (yield* Store).latestConfigRevision;
});

describe("configDiff", () => {
  test("identical configs differ in nothing, whatever the order of a list", () => {
    const reordered = {
      ...configFile,
      repos: { ...configFile.repos, roots: ["~/Documents", "~/Workspace"] as const },
    };
    assert.deepEqual(configDiff(configFile, configFile), []);
    assert.deepEqual(configDiff(configFile, reordered), []);
  });

  test("thresholds, paths and lists each say what changed", () => {
    const current: ConfigFile = {
      ...configFile,
      session_dir: "~/Sessions",
      repos: {
        ...configFile.repos,
        archive_days: 60,
        delete: { paths: configFile.repos.delete.paths, names: ["test-*", "tmp-*"] },
      },
      apps: { ...configFile.apps, keep: [BundleId.make("org.mozilla.firefox")] },
    };
    const changes = configDiff(configFile, current);
    assert.deepEqual(changes, [
      { _tag: "ThresholdChanged", field: "repos.archive_days", from: 90, to: 60 },
      { _tag: "PathChanged", field: "session_dir", from: null, to: "~/Sessions" },
      { _tag: "ListChanged", field: "repos.delete.names", added: ["tmp-*"], removed: [] },
      {
        _tag: "ListChanged",
        field: "apps.keep",
        added: ["org.mozilla.firefox"],
        removed: ["com.figma.Desktop"],
      },
    ]);
    assert.deepEqual(
      changes.map((change) => formatConfigChange(change)),
      [
        "repos.archive_days: 90 -> 60",
        "session_dir: (default) -> ~/Sessions",
        "repos.delete.names: +tmp-*",
        "apps.keep: +org.mozilla.firefox, -com.figma.Desktop",
      ],
    );
  });
});

describe("config revisions in the store", () => {
  test("syncing the same config twice records it once; a change records a new one", async () => {
    const ids = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        const first = yield* store.syncConfigRevision(configFile, EpochSeconds.make(1));
        const same = yield* store.syncConfigRevision(configFile, EpochSeconds.make(2));
        const changed = yield* store.syncConfigRevision(
          { ...configFile, apps: { ...configFile.apps, unused_days: 30 } },
          EpochSeconds.make(3),
        );
        const latest = yield* store.latestConfigRevision;
        return { first, same, changed, latest };
      }),
    );
    assert.equal(ids.first.id, 1);
    assert.deepEqual(ids.same, ids.first, "the same config is not recorded again");
    assert.equal(ids.changed.id, 2);
    assert.equal(ids.changed.file.apps.unused_days, 30);
    assert.deepEqual(ids.latest, ids.changed);
  });

  test("a config changed back is a new revision, so the newest is always in force", async () => {
    const seen = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        const a = yield* store.syncConfigRevision(configFile, EpochSeconds.make(1));
        yield* store.syncConfigRevision(
          { ...configFile, apps: { ...configFile.apps, unused_days: 30 } },
          EpochSeconds.make(2),
        );
        const back = yield* store.syncConfigRevision(configFile, EpochSeconds.make(3));
        return { a, back, latest: yield* store.latestConfigRevision };
      }),
    );
    assert.equal(seen.back.id, 3);
    assert.equal(seen.back.sha256, seen.a.sha256);
    assert.deepEqual(seen.latest?.file, configFile);
  });
});

describe("a run and the config it was planned on", () => {
  test("a run remembers its config; the report and status say when it changed", async () => {
    const env = await makeWorld();
    env.world.add(`${WORKSPACE}/tutorials/a`, 120, START);
    const view = await env.run(applyNew(ALL, quiet));
    assert.equal(view.run.configRevisionId, 1);
    assert.deepEqual(
      [view.configRevisionId, view.latestConfigRevisionId, view.configDiff],
      [1, 1, []],
    );

    await env.setConfig({ repos: { archive_days: 60 } });
    const later = await env.run(viewRun(view.run.id));
    assert.equal(later.configRevisionId, 1);
    assert.equal(later.latestConfigRevisionId, 2);
    assert.deepEqual(later.configDiff, [
      { _tag: "ThresholdChanged", field: "repos.archive_days", from: 90, to: 60 },
    ]);
    assert.equal((await env.run(status)).latest?.configChanged, true);

    await env.setConfig({ repos: { archive_days: 90 } });
    assert.equal((await env.run(status)).latest?.configChanged, false, "changed back");
    await env.dispose();
  });

  test("a config change stops the steps it protects, not the others", async () => {
    const env = await makeWorld();
    const kept = `${WORKSPACE}/tutorials/kept`;
    env.world.add(kept, 120, START);
    env.world.add(`${WORKSPACE}/tutorials/other`, 120, START);
    const view = await env.run(applyNew(ALL, quiet));
    const waiting = view.steps.filter((step) => step.state._tag === "Proposed");
    assert.equal(waiting.length, 2);

    // (An app kept since is refused by its driver's own check: engine-app-actions.)
    await env.setConfig({
      repos: { keep: [...configFile.repos.keep, "~/Workspace/tutorials/kept"] },
    });
    const done = await env.run(continueRun(view.run.id, deciding(waiting, "Trash")));
    const decided = new Set(waiting.map((step) => step.no));
    const outcome = done.steps
      .filter((step) => decided.has(step.no))
      .map((step) => [
        step.subject,
        step.state._tag,
        "reason" in step.state ? step.state.reason : null,
      ]);
    assert.deepEqual(
      outcome.toSorted(([a], [b]) => String(a).localeCompare(String(b))),
      [
        [kept, "Invalidated", "it is kept"],
        [`${WORKSPACE}/tutorials/other`, "Done", null],
      ],
    );
    assert.deepEqual(env.world.trash, [`${WORKSPACE}/tutorials/other`]);
    await env.dispose();
  });
});

describe("scan changes nothing", () => {
  test("a scan records no config revision", async () => {
    const env = await makeWorld();
    env.world.add(`${WORKSPACE}/tutorials/a`, 120, START);
    await env.run(scan(ALL));
    assert.equal(await env.run(latestRevision), null);
    await env.dispose();
  });

  test("the live services record config.json unless told not to, as scan is", async () => {
    // A home of its own, so the real database is never touched.
    const home = mkdtempSync(join(tmpdir(), "mac-cleanup-home-"));
    const file = join(home, "config.json");
    writeFileSync(file, JSON.stringify(configFile));
    const saved = process.env["HOME"];
    process.env["HOME"] = home;
    try {
      const readOnly = await Effect.runPromise(
        latestRevision.pipe(Effect.provide(live({ sync: false }).layer(file))),
      );
      const synced = await Effect.runPromise(
        latestRevision.pipe(Effect.provide(live().layer(file))),
      );
      assert.equal(readOnly, null);
      assert.equal(synced?.id, 1);
      assert.deepEqual(synced?.file, configFile);
    } finally {
      process.env["HOME"] = saved;
      rmSync(home, { recursive: true, force: true });
    }
  });
});
