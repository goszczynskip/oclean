// Skipped where there is no real database. A real database of a migration history this checkout
// does not have is refused read-only and left as it is; then the panel's tests are skipped, saying
// why. Screenshots in e2e/artifacts/real-db/.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, test } from "vitest";
import { Effect } from "effect";
import { historyOf } from "../../src/store/history.ts";
import { copyRealDatabase, REAL_DATABASE } from "../fixtures/realDb.ts";
import { CHECKOUT, makeRoot, type PluginPlace, teardown } from "../support/app.ts";
import { assertNoRun, cliCalls } from "../support/calls.ts";
import { cli } from "../support/cli.ts";
import { assertRepoRows } from "../support/rows.ts";
import { finish, type Running, start } from "../support/scenario.ts";

const OLD_HISTORY =
  "the real database has a migration history from before this checkout's baseline; it renders once the owner's cleanup has started a fresh one";

const UNMEASURED =
  "the real database holds no measurement yet; it renders once the owner has measured";

const sha256Of = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

// Every command that changes something, as the plugin would run it.
const CHANGING: ReadonlyArray<ReadonlyArray<string>> = [
  ["apply"],
  ["apply", "--from-measure", "1", "--select", "x", "--hold"],
  ["apply", "--continue", "r1"],
  ["keep", "/tmp/anything", "--for", "1 day"],
  ["keep", "--app", "com.example.app"],
  ["config", "--set", "{}"],
  ["ignore", "--add", "repos//tmp/example"],
  ["measure"],
  ["answer", "--ask", "a1", "--option", "resolve"],
];

describe(
  "the panel on a read-only copy of the real database",
  { skip: !existsSync(REAL_DATABASE) },
  () => {
    let root: string;
    let place: PluginPlace;
    let running: Running;
    let copy: string;
    let oldHistory = false;
    let unmeasured = false;

    beforeAll(async () => {
      root = await makeRoot();
      const copied = await copyRealDatabase(root);
      assert.ok(copied !== null, "the real database was copied");
      place = copied;
      copy = join(root, "state", "cleanup.db");
      const history = await Effect.runPromise(historyOf(copy, join(CHECKOUT, "drizzle")));
      oldHistory = history === "Foreign";
      if (oldHistory) return;
      const latest = await cli(place, ["measure", "--latest", "--json"]);
      unmeasured = latest.code !== 0 || latest.stdout.trim() === "null";
      running = await start(root, "real-db", place);
      await running.disk.open();
    });

    afterAll(async () => {
      if (running === undefined) {
        if (root !== undefined) await teardown(root);
        return;
      }
      const errors = await finish(running);
      assert.deepEqual(errors, [], "the plugin wrote no errors to the console");
    });

    test("a database of an older migration history is refused and left as it is", async ({
      skip,
    }) => {
      if (!oldHistory) skip("the real database has this checkout's migration history");
      const before = sha256Of(copy);
      const said = await cli(place, ["measure", "--latest", "--json"]);
      assert.equal(said.code, 1, "cleanup measure --latest exits 1");
      assert.match(said.stderr, /migration history this version does not have/);
      assert.match(said.stderr, /read-only/);
      assert.equal(sha256Of(copy), before, "the copy is unchanged");
      assert.deepEqual(
        readdirSync(dirname(copy)).filter((name) => name.includes(".old-")),
        [],
        "nothing was set aside",
      );
    });

    test("it renders the real measurement", async ({ skip }) => {
      if (oldHistory) skip(OLD_HISTORY);
      if (unmeasured) skip(UNMEASURED);
      const { app, disk } = running;
      await app.page.waitFor(
        `/Measured/.test(document.querySelector('[aria-label="Categories"]')?.closest("div")?.parentElement?.innerText ?? "") || /Measured/.test(document.body.innerText)`,
        "the measurement's date",
      );
      await disk.settledFooter();
      const shown = Date.now();
      await app.page.screenshot("01-real-measurement");
      for (const category of ["Apps", "Repos"]) await disk.expand(category);
      assert.ok((await disk.owners()).length > 0, "owners are listed");
      await app.page.waitFor(
        `document.querySelector('[aria-label="Categories"] img[src^="data:image/png"]') !== null`,
        "the apps' icons",
      );
      const iconsAfter = Date.now() - shown;
      await disk.scrollTo('[aria-label="Categories"]', "start");
      await app.page.screenshot("02-real-apps-repos");
      const iconCalls = (await cliCalls(app)).filter((call) => call.command === "app-icon");
      assert.equal(iconCalls.length, 1, "every app's icon is asked of the CLI in one call");
      assert.ok(iconsAfter < 10_000, `the icons showed ${iconsAfter} ms after the measurement`);
    });

    test("the repositories' rows: no archive or git gc of their own, no name twice", async ({
      skip,
    }) => {
      if (oldHistory) skip(OLD_HISTORY);
      if (unmeasured) skip(UNMEASURED);
      const { app, disk } = running;
      const repos = (await disk.owners()).filter((one) => one.category === "Repos");
      assert.ok(repos.length > 0, "repositories are listed");
      for (const repo of repos) assertRepoRows(repo.label, await disk.holdings(repo.label));
      const first = repos[0]?.label ?? "";
      await disk.scrollTo(`button[aria-label="Show what ${first} holds"]`, "start");
      await app.page.screenshot("03-real-repo-rows");
    });

    test("every command that changes something refuses", async () => {
      for (const args of CHANGING) {
        const said = await cli(place, args);
        assert.equal(said.code, 1, `cleanup ${args.join(" ")} exits 1`);
        assert.match(said.stderr, /read-only/, `cleanup ${args.join(" ")} says it is read-only`);
      }
    });

    test("Measure in the panel refuses and records nothing", async ({ skip }) => {
      if (oldHistory) skip(OLD_HISTORY);
      const { app, disk } = running;
      const earlier = await cli(place, ["measure", "--latest", "--json"]);
      await app.page.click({ selector: "header button", text: "Measure" });
      await app.page.waitFor(
        `/read-only/.test(document.body.innerText)`,
        "the panel to say Measure was refused",
      );
      await app.page.screenshot("04-measure-refused", await disk.panelRect());
      const now = await cli(place, ["measure", "--latest", "--json"]);
      assert.equal(now.stdout, earlier.stdout, "the newest measurement is the same");
      await assertNoRun(app, "a read-only copy is only looked at");
    });
  },
);
