// What the Disk panel shows while the CLI is slow, fails, or answers out of order (faults.ts): never
// "no config" or "not measured" for a read that failed or is still out, placeholders only where a
// value is missing, a click that shows at once, and rows that do not move while anything is read
// (stability.ts). Screenshots and layout-shift.json in e2e/artifacts/transient/.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, test } from "vitest";
import { setFaults } from "../support/faults.ts";
import { measureWhen } from "../support/measuring.ts";
import { type Fixture, finish, startOnFixture } from "../support/scenario.ts";
import { type Look, look, report, type Shift, shiftOf } from "../support/stability.ts";

const NO_CONFIG = "There is no config yet";

// Rows, titles, figures and the header keep their place to within a rounding.
const STILL = 0.5;

const assertStill = (shift: Shift) => {
  assert.ok(shift.compared > 0, `${shift.from} → ${shift.to}: rows to compare`);
  for (const key of [
    "rows",
    "titles",
    "titleCells",
    "controlCells",
    "figureEdges",
    "header",
  ] as const) {
    assert.ok(
      shift[key] <= STILL,
      `${shift.from} → ${shift.to}: ${key} moved ${shift[key]}px (at most ${STILL})`,
    );
  }
};

describe("the Disk panel while the CLI is slow, fails, or answers out of order", () => {
  let fixture: Fixture;
  const shifts: Array<Shift> = [];
  const looks = new Map<string, Look>();

  const panelText = () =>
    fixture.app.page.eval(
      `(document.querySelector('[aria-label="Categories"]')?.closest("[data-tip-bounds]")?.innerText ?? "").replace(/\\s+/g, " ")`,
      Schema.String,
    );

  // Waits until the panel's header says `pattern` (or, with `not`, no longer does).
  const headerSays = async (pattern: RegExp, what: string, timeoutMs: number, not = false) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (pattern.test(await measureWhen(fixture.app.page)) !== not) return;
      await sleep(250);
    }
    await fixture.app.page.screenshot(`timeout-${what.replaceAll(/\W+/g, "-")}`);
    throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
  };

  const lookAs = async (name: string) => {
    const seen = await look(fixture.disk, fixture.app.page, name);
    looks.set(name, seen);
    await fixture.app.page.screenshot(name, await fixture.disk.panelRect());
    return seen;
  };

  const compare = (from: string, to: string) => {
    const [a, b] = [looks.get(from), looks.get(to)];
    if (a === undefined || b === undefined) throw new Error(`no look ${from} or ${to}`);
    const shift = shiftOf(a, b);
    shifts.push(shift);
    assertStill(shift);
  };

  beforeAll(async () => {
    // The status fails throughout the opening; the stored measurement takes 6 s.
    fixture = await startOnFixture("transient", [
      { command: "status", delaySeconds: 0, exitCode: 1, once: false },
      { command: "measure --latest", delaySeconds: 6, exitCode: 0, once: true },
    ]);
    await fixture.disk.open();
  });

  afterAll(async () => {
    if (fixture === undefined) return;
    await report(fixture.app.page, shifts).catch(() => null);
    const errors = await finish(fixture);
    assert.deepEqual(errors, [], "the plugin wrote no errors to the console");
  });

  test("opening while the measurement is read and the status fails: placeholders, never no config", async () => {
    // The panel slides in: looked at once it is still.
    await sleep(800);
    const reading = await lookAs("01-reading-placeholders");
    assert.ok(reading.placeholders > 0, "missing values show placeholders");
    assert.match(await fixture.disk.footer(), /Reading the stored measurement/);
    assert.ok(!(await panelText()).includes(NO_CONFIG), "a failed status read is not no config");
    await headerSays(/Not measured yet/, "the first-run state", 30_000);
    const first = await lookAs("02-first-run");
    assert.equal(first.placeholders, 0, "nothing is missing once read");
    assert.ok(!(await panelText()).includes(NO_CONFIG), "still no no-config card");
    compare("01-reading-placeholders", "02-first-run");
    await setFaults(fixture.app.appRoot, []);
  });

  test("a click on Measure shows measuring at once, while the start is slow", async () => {
    // The start reads the newest measurement before it takes the job; the
    // measurement's items then take 6 s, so the presets arrive after it.
    await setFaults(fixture.app.appRoot, [
      { command: "measure --latest", delaySeconds: 5, exitCode: 0, once: true },
      { command: "measure --items", delaySeconds: 6, exitCode: 0, once: false },
    ]);
    await fixture.app.page.click({ selector: "header button", text: "Measure" });
    await sleep(700);
    const header = await measureWhen(fixture.app.page);
    const measuring = await fixture.app.page.eval(
      `document.querySelector("[data-measure-when]")?.dataset.measuring === "true"`,
      Schema.Boolean,
    );
    await lookAs("03-measure-clicked");
    assert.ok(measuring, "the header says it measures at once");
    assert.match(header, /^Measuring/, "the header's text says it at once");
    await headerSays(/Measured/, "the measurement", 240_000);
    const reading = await lookAs("04a-measured-items-reading");
    assert.ok(reading.placeholders > 0, "the figures and presets not read yet are placeholders");
    await setFaults(fixture.app.appRoot, []);
    await fixture.disk.settledFooter();
    await lookAs("04-measured");
    compare("04a-measured-items-reading", "04-measured");
  });

  test("measuring again with a slow, then failing items read: the rows stay, the failure says why", async () => {
    // The new measurement's items take 8 s, and the first read of them fails.
    await setFaults(fixture.app.appRoot, [
      { command: "measure --items", delaySeconds: 8, exitCode: 0, once: false },
      { command: "measure --items", delaySeconds: 0, exitCode: 1, once: true },
    ]);
    await fixture.app.page.click({ selector: "header button", text: "Measure" });
    await headerSays(/^Measuring/, "the second measurement going", 20_000);
    await headerSays(/^Measured/, "the second measurement", 240_000);
    await lookAs("05-refetching-items");
    compare("04-measured", "05-refetching-items");
    await fixture.app.page.waitFor(
      `[...document.querySelectorAll("footer")].some((one) => /could not be read/.test(one.innerText))`,
      "the items' failure",
      60_000,
    );
    await lookAs("06-items-failed");
    compare("04-measured", "06-items-failed");
    await setFaults(fixture.app.appRoot, []);
    await fixture.app.page.click({ selector: "footer button", text: "Try again" });
    const until = Date.now() + 60_000;
    while ((await fixture.disk.footer()).includes("could not be read")) {
      if (Date.now() > until) throw new Error("the items were not read again");
      await sleep(250);
    }
    await fixture.disk.settledFooter();
    await lookAs("07-items-read-again");
    assert.ok(
      !(await fixture.disk.footer()).includes("could not be read"),
      "read again: no failure",
    );
    compare("04-measured", "07-items-read-again");
  });
});
