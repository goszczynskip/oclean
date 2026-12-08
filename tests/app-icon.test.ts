// App icons for the Disk panel: the CLI keeps each bundle's answer in the
// state folder by path and last change (an app with no icon is remembered
// too, and an updated app is read afresh); the server part asks it once for
// all the bundles it does not remember (per path while the bundle stays the
// same); and what a Clean sends the CLI:
// action ids as --select, stops as one --selection, every Destructive one
// confirmed at once when the owner said so.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, onTestFinished, test } from "vitest";
import { Effect, Schema } from "effect";
import { Selection } from "../src/engine/selection.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { cachedAppIcon } from "../src/system/appIcon.ts";
import { appIcons } from "../plugin/src/server/appIcons.ts";
import { fromMeasureArgs } from "../plugin/src/server/clean.ts";

const scratch = () => mkdtempSync(join(tmpdir(), "mac-cleanup-icon-"));

describe("an app's icon, cached", () => {
  test("an app with no icon file is null, and remembered as such", async () => {
    const dir = scratch();
    try {
      const app = AbsolutePath.make(join(dir, "Nothing.app"));
      mkdirSync(app);
      const folder = join(dir, "icons");
      assert.equal(await Effect.runPromise(cachedAppIcon(folder, app)), null);
      assert.equal(readdirSync(folder).length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a cached answer is read back while the bundle is unchanged; a changed one is read afresh", async () => {
    const dir = scratch();
    try {
      const app = AbsolutePath.make(join(dir, "Cached.app"));
      mkdirSync(app);
      const folder = join(dir, "icons");
      await Effect.runPromise(cachedAppIcon(folder, app));
      const [file] = readdirSync(folder);
      writeFileSync(join(folder, file ?? assert.fail()), "iVBORw0KGgo=");
      assert.equal(await Effect.runPromise(cachedAppIcon(folder, app)), "iVBORw0KGgo=");
      utimesSync(app, new Date(), new Date(Date.now() + 60_000));
      assert.equal(await Effect.runPromise(cachedAppIcon(folder, app)), null);
      assert.equal(readdirSync(folder).length, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a path that is not there has no icon", async () => {
    const dir = scratch();
    try {
      const gone = AbsolutePath.make(join(dir, "Gone.app"));
      assert.equal(await Effect.runPromise(cachedAppIcon(join(dir, "icons"), gone)), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Bundle folders under a scratch folder that goes when the test ends.
const appsIn = (names: ReadonlyArray<string>) => {
  const dir = scratch();
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const paths = names.map((name) => join(dir, name));
  for (const path of paths) mkdirSync(path);
  return { dir, paths };
};

// The CLI's answer for a bundle: every one but NoIcon.app has an icon.
const pngOf = (path: string) => (path.endsWith("NoIcon.app") ? null : `PNG of ${path}`);

// The server part's icons over a CLI that records each call.
const recording = () => {
  const calls: Array<ReadonlyArray<string>> = [];
  const icons = appIcons((paths) => {
    calls.push(paths);
    return Effect.succeed({ icons: paths.map((path) => ({ bundlePath: path, png: pngOf(path) })) });
  });
  return { calls, icons: (paths: ReadonlyArray<string>) => Effect.runPromise(icons(paths)) };
};

describe("the server part's icons", () => {
  test("the bundles asked together go to the CLI in one call", async () => {
    const { paths } = appsIn(["A.app", "B.app", "NoIcon.app"]);
    const { calls, icons } = recording();
    const found = await icons(paths);
    assert.equal(calls.length, 1);
    assert.deepEqual(
      found.map((one) => one.png),
      paths.map((path) => pngOf(path)),
    );
  });

  test("a bundle unchanged since is answered without the CLI; a changed one is asked again", async () => {
    const {
      paths: [a = "", b = ""],
    } = appsIn(["A.app", "B.app"]);
    const { calls, icons } = recording();
    await icons([a]);
    await icons([a, b]);
    assert.deepEqual(calls, [[a], [b]]);
    await icons([a, b]);
    assert.equal(calls.length, 2);
    utimesSync(a, new Date(), new Date(Date.now() + 60_000));
    await icons([a, b]);
    assert.deepEqual(calls.at(-1), [a]);
  });

  test("a bundle that is not there is left out and costs no call", async () => {
    const { dir } = appsIn([]);
    const { calls, icons } = recording();
    assert.deepEqual(await icons([join(dir, "Missing.app")]), []);
    assert.deepEqual(calls, []);
  });

  test("many bundles go in a few calls, each a bounded command line", async () => {
    const { paths } = appsIn(Array.from({ length: 450 }, (_, at) => `App${at}.app`));
    const { calls, icons } = recording();
    assert.equal((await icons(paths)).length, 450);
    assert.ok(calls.length <= 3, `${calls.length} calls`);
    assert.deepEqual(calls.flat().toSorted(), paths.toSorted());
  });
});

describe("what a Clean sends the CLI", () => {
  // What the CLI's --selection flag reads (cli/shared.ts selectionFlag).
  const readSelection = Schema.decodeUnknownSync(Schema.fromJsonString(Selection));
  const selectionIn = (args: ReadonlyArray<string>) =>
    args.flatMap((arg, at) => (args[at - 1] === "--selection" ? readSelection(arg) : []));

  test("the whole choice as one --selection the CLI reads back; every Destructive one confirmed", () => {
    const select = ["a", { owner: "docker/desktop", stop: "Deeper" as const }, { action: "b" }];
    const args = fromMeasureArgs({ snapshot: 7, select, confirmDestructive: true });
    assert.deepEqual(selectionIn(args), select);
    assert.deepEqual(args.slice(0, 3), ["apply", "--from-measure", "7"]);
    assert.ok(args.includes("--confirm-all-destructive") && args.at(-1) === "--hold");
  });

  test("named confirmations and discarded changes go as their own flags", () => {
    const args = fromMeasureArgs({
      snapshot: 7,
      select: ["a", "b"],
      confirmDestructive: ["b"],
      discardChanges: true,
    });
    assert.deepEqual(selectionIn(args), ["a", "b"]);
    assert.deepEqual(args.slice(-4), ["--confirm-destructive", "b", "--discard-changes", "--hold"]);
  });
});
