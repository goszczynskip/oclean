// Before a cleanup starts (owner report 2026-12-05: the owner agreed to close apps, apps were
// asked to quit, many did not close, and only then was the run refused "config.json changed").
// A measurement taken with a config that means something else: Clean says why where it is, with
// Measure again, and nothing is asked, closed or run. Apps to close (owner decision 2026-12-06): the
// box over the bottom bar lists them, icon and name, each with its own small Close and a status slot;
// the bottom bar is the one place for the primary action ("Close N apps and clean", "Clean without
// …", Try again); each app is closed as its Quit menu does, never forced; a row's Close starts no
// cleaning; the run starts once nothing is in the way. The bar keeps its box in every state
// (measured, written to bar-shift.json). The apps are this scenario's own (fixtures/quitApp.ts).
// Screenshots in e2e/artifacts/prepare/.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, test } from "vitest";
import { buildQuitApp, launchApp, makeReal, pidsOf, setMode } from "../fixtures/quitApp.ts";
import { assertNoRun, cliCalls, runCalls } from "../support/calls.ts";
import { cli } from "../support/cli.ts";
import { stopProcess } from "../support/processes.ts";
import { annexApps, bar, type BarLook } from "../support/dock.ts";
import { type Fixture, finish, startOnFixture } from "../support/scenario.ts";

const ASKED = `document.querySelector('[aria-label="Asked of you"]')`;
const askedText = `(${ASKED}?.innerText ?? "")`;
const REFUSAL = `document.querySelector('footer[data-refusal="true"]')`;
const WHY = `document.querySelector('[aria-label="Why no cleanup can start"]')`;
const primaryIs = (words: string) =>
  `document.querySelector('footer [data-primary="true"] button')?.innerText.trim().startsWith(${JSON.stringify(words)})`;

// What the plugin asked the CLI that asks, closes or runs anything.
const acting = async (fixture: Fixture) =>
  (await cliCalls(fixture.app)).filter((call) =>
    ["preflight", "answer", "apply"].includes(call.command),
  );

const waitGone = async (bundle: string, withinMs: number) => {
  for (let waited = 0; waited < withinMs; waited += 250) {
    if ((await pidsOf(bundle)).length === 0) return true;
    await sleep(250);
  }
  return false;
};

describe("before a cleanup starts", () => {
  let fixture: Fixture;
  // The bottom bar at each screenshot: its box must not move.
  const looks: Array<{ name: string; bar: BarLook }> = [];
  let binary: string | null = null;

  beforeAll(async () => {
    fixture = await startOnFixture("prepare");
    binary = await buildQuitApp(fixture.app.root);
  });

  afterAll(async () => {
    if (fixture === undefined) return;
    const errors = await finish(fixture);
    assert.deepEqual(errors, [], "the plugin wrote no errors to the console");
  });

  test("a measurement taken with another config: Clean says why, asks and runs nothing", async () => {
    const { app, disk, world } = fixture;
    const place = { config: world.config, home: world.home };
    const measured = await cli(place, ["measure", "--json"]);
    assert.equal(measured.code, 0, measured.stderr);
    // The owner changes what the config means after measuring.
    const file = JSON.parse(await readFile(world.config, "utf8")) as {
      apps: { unused_days: number };
    };
    await writeFile(
      world.config,
      JSON.stringify({ ...file, apps: { ...file.apps, unused_days: 120 } }, null, 2),
    );
    await disk.open();
    await app.page.waitFor(`${REFUSAL} !== null`, "Clean to say why it cannot start", 60_000);
    const said = await app.page.eval(`${WHY}.innerText`, Schema.String);
    assert.match(said, /config\.json changed since measurement \d+ was taken/);
    assert.match(said, /apps\.unused_days: 90 -> 120/, `it says what changed: ${said}`);
    assert.equal((await bar(app.page)).primary, "Measure again", "the bar's one primary");
    await app.page.waitFor(
      `document.querySelector('[aria-label="Categories"] [data-placeholder]') === null`,
      "the rows' figures",
      60_000,
    );
    await app.page.screenshot("01-stale", await disk.panelRect());
    looks.push({ name: "01-stale", bar: await bar(app.page) });
    assert.deepEqual(await acting(fixture), [], "nothing was asked, closed or run");

    // Measure again takes the config as it is now: Clean can start from the new measurement.
    await app.page.click({ selector: "footer button", text: "Measure again" });
    await app.page.waitFor(`${REFUSAL} === null`, "the refusal to go once measured", 180_000);
    await app.page.waitFor(
      `document.querySelector("[data-measure-when]")?.dataset.measuring === "false"`,
      "the new measurement to be read",
      120_000,
    );
    await app.page.screenshot("02-measured-again", await disk.panelRect());
    looks.push({ name: "02-measured-again", bar: await bar(app.page) });
    assert.deepEqual(await acting(fixture), [], "measuring asks, closes and runs nothing");
  });

  test("apps to close: one ask, each closed by its Quit and saying how it went, never forced", async (context) => {
    const { app, disk, world } = fixture;
    if (binary === null) {
      context.skip("no Swift compiler: the real apps cannot be built");
      return;
    }
    const paintbox = await makeReal(binary, world.home, "Paintbox", "hang");
    const notewell = await makeReal(binary, world.home, "Notewell", "quit");
    await launchApp(paintbox);
    await launchApp(notewell);
    for (const bundle of [paintbox, notewell]) {
      for (let waited = 0; (await pidsOf(bundle)).length === 0 && waited < 15_000; waited += 250) {
        await sleep(250);
      }
      assert.ok((await pidsOf(bundle)).length > 0, `${bundle} runs`);
    }

    await disk.settledFooter();
    await disk.expand("Apps");
    await disk.tick("Paintbox");
    await disk.tick("Notewell");
    for (const owner of ["Paintbox", "Notewell"]) {
      assert.equal((await disk.owner(owner)).checked, "true", `${owner} is ticked`);
    }
    assert.match(await disk.settledFooter(), /Clean/);
    looks.push({ name: "03-chosen", bar: await bar(app.page) });
    await app.page.click({ selector: "footer button", text: "Clean", exact: false });
    await app.page.waitFor(primaryIs("Close 2 apps and clean"), "the apps to close", 60_000);
    const asked = await app.page.eval(askedText, Schema.String);
    assert.match(asked, /Close these apps to clean them/);
    assert.doesNotMatch(asked, /OpenCode/, "the host is never asked to close");
    assert.doesNotMatch(asked, /\d+(\.\d+)? (MB|GB)/, "no sizes in the box: the bar says them");
    assert.deepEqual(
      (await annexApps(app.page)).map((one) => [one.name, one.status, one.close]),
      [
        ["Notewell", "Open", true],
        ["Paintbox", "Open", true],
      ],
      "icon and name, and each row's own Close",
    );
    const offered = await bar(app.page);
    // Only the two apps are picked: without them nothing would be cleaned, so no Clean without.
    assert.deepEqual(offered.buttons, ["Cancel", offered.primary]);
    await app.page.screenshot("04-asked", await disk.panelRect());
    looks.push({ name: "04-asked", bar: offered });
    await assertNoRun(app, "nothing runs while apps are asked to close");

    // Notewell from its row: only it closes, and no cleaning starts.
    await app.page.click({ selector: '[data-app="dev.fixture.notewell"] button', text: "Close" });
    await app.page.waitFor(
      `document.querySelector('[data-app="dev.fixture.notewell"] [data-status]')?.dataset.status === "Closed"`,
      "Notewell's row to say it closed",
      60_000,
    );
    assert.ok(await waitGone(notewell, 5_000), "Notewell quit");
    assert.ok((await pidsOf(paintbox)).length > 0, "Paintbox was not asked");
    await app.page.waitFor(primaryIs("Close 1 app and clean"), "the bar to follow", 30_000);
    assert.ok(
      (await bar(app.page)).buttons.some((one) => one.startsWith("Clean without them · ")),
      "with Notewell closed, its items can be cleaned without Paintbox",
    );
    await app.page.screenshot("05-row-closed", await disk.panelRect());
    looks.push({ name: "05-row-closed", bar: await bar(app.page) });
    await assertNoRun(app, "a row's Close starts no cleaning");

    // The bar's primary: Paintbox is asked, shows a dialog, and is not forced.
    await app.page.click({ selector: 'footer [data-primary="true"] button' });
    await app.page.waitFor(
      `document.querySelector('[data-app="dev.fixture.paintbox"] [data-status]')?.dataset.status === "Asking"`,
      "Paintbox's row to say it waits for you",
      90_000,
    );
    assert.ok((await pidsOf(paintbox)).length > 0, "Paintbox, asking, was not forced");
    assert.deepEqual(
      (await annexApps(app.page)).map((one) => [one.name, one.said]),
      [
        ["Notewell", "Closed"],
        ["Paintbox", "Waiting for you"],
      ],
    );
    await app.page.waitFor(
      primaryIs("Clean without Paintbox"),
      "the bar to offer the rest",
      30_000,
    );
    const outcome = await bar(app.page);
    assert.ok(
      outcome.buttons.includes("Try again"),
      `Try again is the bar's: ${outcome.buttons.join(" | ")}`,
    );
    await app.page.screenshot("06-outcome", await disk.panelRect());
    looks.push({ name: "06-outcome", bar: outcome });
    await assertNoRun(app, "a run starts only once nothing is in the way");

    // The owner answers Paintbox's question (here: it goes), then Try again: the cleaning starts.
    await setMode(world.home, "Paintbox", "quit");
    for (const pid of await pidsOf(paintbox)) await stopProcess(pid, 3_000);
    await app.page.click({ selector: "footer button", text: "Try again" });
    await app.page.waitFor(
      `[...document.querySelectorAll("footer button")].some((b) => b.innerText.trim() === "Close")`,
      "the run to finish",
      180_000,
    );
    await app.page.screenshot("07-done", await disk.panelRect());
    looks.push({ name: "07-done", bar: await bar(app.page) });
    await writeFile(
      join(app.page.artifacts, "bar-shift.json"),
      JSON.stringify(
        looks.map((one) => ({
          name: one.name,
          box: one.bar.box,
          text: one.bar.text,
          buttons: one.bar.buttons,
        })),
        null,
        2,
      ),
    );
    const [first] = looks;
    for (const one of looks) {
      assert.deepEqual(
        [one.bar.box.y, one.bar.box.height, one.bar.box.width],
        [first?.bar.box.y, first?.bar.box.height, first?.bar.box.width],
        `the bar keeps its box: ${first?.name} → ${one.name}`,
      );
    }
    const runs = await runCalls(app);
    // One run: started from the measurement (held), then continued.
    const said = runs.map((call) => call.args.slice(0, 2).join(" "));
    assert.ok(
      said[0]?.startsWith("--from-measure") &&
        said.slice(1).every((one) => one === "--continue r1"),
      `one run, once nothing was in the way: ${said.join(" | ")}`,
    );
    const caches = join(world.home, "Library", "Caches", "dev.fixture.paintbox");
    assert.ok(!existsSync(caches), "Paintbox's caches went");
  });
});
