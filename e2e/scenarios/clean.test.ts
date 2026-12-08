// Screenshots in e2e/artifacts/clean/.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test } from "vitest";
import { Schema } from "effect";
import { assertNoRun, runCalls } from "../support/calls.ts";
import { latestReport, pathsIn } from "../support/cli.ts";
import { measure } from "../support/measuring.ts";
import { type Fixture, finish, startOnFixture } from "../support/scenario.ts";
import { waitForActingTraces } from "../support/traces.ts";

const isUnder = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

// A process whose command line runs from inside the app's bundle, as one of
// its helpers would ("; :" keeps the shell from exec'ing into sleep).
const runFromInside = (home: string, app: string): ChildProcess =>
  spawn(
    "/bin/sh",
    ["-c", "sleep 600; :", join(home, "Applications", `${app}.app`, "Contents", "MacOS", app)],
    { stdio: "ignore" },
  );

const ASKED = `document.querySelector('[aria-label="Asked of you"]')`;
const askedText = `(${ASKED}?.innerText ?? "")`;
// What the box asks is answered from the bottom bar (owner decision 2026-12-06).
const tryAgain = { selector: "footer button", text: "Try again" };

// The Y of an "X of Y MB" figure, in MB.
const totalOf = (figure: string) => Number(/of ≥? ?([\d.]+) MB/.exec(figure)?.[1] ?? Number.NaN);

// The bar's primary, and the annex's confirm of the Trash (owner decision 2026-12-06: no buttons
// in the annex).
const PRIMARY = `document.querySelector('footer [data-primary="true"] button')`;
const TRASH_CONFIRM = `document.querySelector("[data-run-trash]")`;

describe("cleaning a Safe selection on the fixture", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startOnFixture("clean");
    await fixture.disk.open();
    await measure(fixture.disk);
  });

  afterAll(async () => {
    if (fixture === undefined) return;
    const errors = await finish(fixture);
    assert.deepEqual(errors, [], "the plugin wrote no errors to the console");
  });

  test("Paintbox's caches and blog's dependencies go, nothing else", async () => {
    const { app, disk, world } = fixture;
    const caches = join(world.home, "Library", "Caches", "dev.fixture.paintbox");
    const data = join(world.home, "Library", "Application Support", "Paintbox", "Documents");
    const blog = join(world.home, "Workspace", "blog");
    const gone = join(world.home, "Library", "Caches", "dev.fixture.oldchat");
    const pip = join(world.home, "Library", "Caches", "pip");
    assert.ok(existsSync(caches) && existsSync(join(blog, "node_modules")), "the fixture is there");
    // Something of the owner's already in the Trash: emptying the run's items never touches it.
    mkdirSync(world.trash, { recursive: true });
    writeFileSync(join(world.trash, "keep-me.txt"), "mine");

    await disk.expand("Apps");
    await disk.expand("Repos");
    await disk.expand("Package managers");
    await disk.tick("Paintbox");
    await disk.tick("blog");
    const packages = (await disk.owners()).filter((one) => one.category === "Package managers");
    assert.deepEqual(
      packages.map((one) => one.label),
      ["pip cache"],
      "the package managers' owner is pip's cache",
    );
    await disk.tick("pip cache");
    // An uninstalled app's leftovers: the owner's own, they go to the Trash.
    const leftovers = (await disk.owners()).find(
      (one) => one.stops.length === 1 && one.stops[0]?.label === "Remove leftovers",
    );
    assert.ok(leftovers !== undefined, "Oldchat's leftovers are an owner");
    await disk.chooseStop(leftovers.label, "Remove leftovers");
    await disk.waitForIcons(["Paintbox"]);
    const chosen = await disk.settledFooter();
    assert.match(chosen, /items? in 3 categories/);
    // What each could free before the run ("0 of 98 MB" → 98 MB), to compare once it is done.
    const before = { paintbox: totalOf((await disk.owner("Paintbox")).figure) };
    // pip's cache is cleaned by pip3, which a confined cleanup never runs: its step is skipped,
    // and the panel says why under its row.
    await app.page.screenshot("01-chosen", await disk.panelRect());
    await assertNoRun(app, "ticking only picks");

    const helper = runFromInside(world.home, "Paintbox");
    try {
      await app.page.click({ selector: "footer button", text: "Clean", exact: false });
      await app.page.waitFor(
        `${askedText} !== "" && [...document.querySelectorAll("footer button")].some((b) => b.innerText.trim() === "Try again")`,
        "the blocker's ask",
        60_000,
      );
      await app.page.screenshot("02-blocked", await disk.panelRect());
      assert.ok(existsSync(caches), "nothing acted while something is in the way");
      await assertNoRun(app, "the preflight's ask comes before any run");
      assert.equal((await disk.owner("Paintbox")).checked, "true", "the pick stays while asked");
      assert.match(await disk.footer(), /3 categories/, "the bar still says what is picked");

      await app.page.click(tryAgain);
      await app.page.waitFor(`${askedText}.includes("Still so:")`, "the ask, asked again", 60_000);
      const still = await app.page.eval(askedText, Schema.String);
      assert.doesNotMatch(still, /only a blocker|refused/i, `Try again is not refused: ${still}`);
      await app.page.screenshot("03-still-blocked", await disk.panelRect());
    } finally {
      helper.kill();
    }
    await app.page.click(tryAgain);
    // Removing the leftovers is for good: confirmed in its ask before it runs.
    await app.page.waitFor(
      `${askedText}.includes("Removes permanently") && ${PRIMARY}?.innerText.trim() === "I confirm"`,
      "the confirmation's ask, confirmed from the bar",
      60_000,
    );
    await app.page.screenshot("03a-confirm-for-good", await disk.panelRect());
    await app.page.click({ selector: 'footer [data-primary="true"] button', text: "I confirm" });
    await app.page.waitFor(
      `document.querySelector('[aria-label="Categories"]') && [...document.querySelectorAll("footer button")].some((b) => b.innerText.trim() === "Close")`,
      "the run to finish",
      180_000,
    );
    await app.page.screenshot("04-done", await disk.panelRect());
    assert.ok(
      (await runCalls(app)).length > 0,
      "once nothing is in the way, Clean asked for the run",
    );
    for (const owner of ["Paintbox", "blog"]) {
      assert.equal((await disk.owner(owner)).checked, "true", `${owner} stays ticked by its run`);
    }
    const done = await disk.footer();
    assert.match(done, /Freed|freed/, `the run bar says what was freed: ${done}`);

    assert.ok(!existsSync(caches), "Paintbox's caches left their place");
    const trashed = readdirSync(world.trash);
    // Caches come back by themselves: deleted outright; an uninstalled app's leftovers are the
    // owner's: to the Trash.
    assert.ok(
      !trashed.includes("dev.fixture.paintbox"),
      `caches are deleted, not trashed: ${trashed.join(", ")}`,
    );
    assert.ok(
      trashed.includes("dev.fixture.oldchat"),
      `in the fixture's Trash: ${trashed.join(", ")}`,
    );
    assert.ok(!existsSync(gone), "the leftovers left their place");
    assert.ok(existsSync(pip), "the skipped cache stays");
    const panelText = await app.page.eval(`document.body.innerText`, Schema.String);
    const report = await latestReport({ config: world.config, home: world.home });
    const skipped = report.steps.filter((one) => one.state._tag === "Invalidated");
    assert.ok(
      skipped.every((one) => one.detail !== null && panelText.includes(one.detail ?? "")),
      `each skipped step says why in the panel: ${skipped.map((one) => one.detail).join("; ")} / ${panelText.slice(panelText.indexOf("pip"), panelText.indexOf("pip") + 300)}`,
    );
    await disk.scrollTo(
      '[role="checkbox"][aria-label="Include pip cache in this cleanup"]',
      "center",
    );
    await app.page.screenshot("04a-skipped-why", await disk.panelRect());

    // The end of the run offers to empty what it put in the Trash, those items only, confirmed.
    await app.page.waitFor(
      `document.querySelector("footer")?.innerText.includes("in the Trash") && /^Empty \\d+ items? from the Trash$/.test(${PRIMARY}?.innerText.trim() ?? "")`,
      "the bar's Empty from the Trash",
    );
    await app.page.click({ selector: 'footer [data-primary="true"] button' });
    await app.page.waitFor(
      `${TRASH_CONFIRM}?.innerText.includes("cannot be undone") && ${PRIMARY}?.innerText.trim() === "Delete for good"`,
      "the confirm, in the annex, with the bar's Delete for good",
    );
    assert.equal(
      await app.page.eval(
        `document.querySelectorAll('[aria-label="Asked of you"] button').length`,
        Schema.Number,
      ),
      0,
      "no button in the annex",
    );
    await app.page.screenshot("04b-empty-trash-confirm", await disk.panelRect());
    await app.page.click({ selector: "footer button", text: "Delete for good" });
    await app.page.waitFor(
      `${TRASH_CONFIRM} === null && ${PRIMARY}?.innerText.trim() === "Close"`,
      "the run's items emptied from the Trash",
    );
    const left = readdirSync(world.trash);
    assert.ok(!left.includes("dev.fixture.oldchat"), `emptied: ${left.join(", ")}`);
    assert.ok(left.includes("keep-me.txt"), "the rest of the Trash stays");
    await app.page.screenshot("04c-trash-emptied", await disk.panelRect());
    assert.ok(existsSync(data), "Paintbox's documents stay (Safe keeps data)");
    assert.ok(!existsSync(join(blog, "node_modules")), "blog's node_modules are gone");
    assert.ok(existsSync(join(blog, "posts", "hello.md")), "blog's own files stay");
    assert.ok(existsSync(join(blog, ".git")), "blog stays a repository");

    await app.page.click({ selector: "footer button", text: "Close", exact: false });
    await app.page.waitFor(
      `document.querySelector('[role="checkbox"][aria-label="Include Paintbox in this cleanup"]')?.getAttribute("aria-checked") === "false"`,
      "the pick to be done with once the run is closed",
    );
    await app.page.screenshot("05-closed", await disk.panelRect());
    // What the run took is not shown with its old size any more.
    // What the run took is not shown with its old size: the measurement is read again as it stands
    // (law D1): the leftovers it removed are gone, Paintbox frees what its caches no longer hold.
    await app.page.waitFor(
      `!document.body.innerText.includes("Reading what was measured") && !document.body.innerText.includes("dev.fixture.oldchat")`,
      "the measurement read again after the run",
      60_000,
    );
    await app.page.screenshot("06-after-run", await disk.panelRect());
    const paintbox = totalOf((await disk.owner("Paintbox")).figure);
    assert.ok(
      paintbox < before.paintbox,
      `Paintbox could free ${paintbox} MB, was ${before.paintbox}`,
    );
  });

  test("every step of the run acted inside the fixture's home", async () => {
    const { world } = fixture;
    const report = await latestReport({ config: world.config, home: world.home });
    assert.ok(report.steps.length > 0, "the run has steps");
    const done = report.steps.filter((step) => step.state._tag === "Done");
    assert.ok(
      done.length > 0,
      `steps were done: ${report.steps.map((s) => `${s.ref} ${s.state._tag} ${s.detail ?? ""}`).join("; ")}`,
    );
    for (const step of report.steps) {
      for (const path of pathsIn(step.spec)) {
        assert.ok(isUnder(path, world.home), `${step.ref} names ${path}, outside ${world.home}`);
      }
    }
  });

  test("the run left one trace from the plugin's call to each step, in the local diagnostics", async () => {
    const logs = join(fixture.world.state, "logs");
    const found = await waitForActingTraces(logs);
    assert.ok(found.length > 0, `a trace in ${logs} runs from "cli apply" to a step's act`);
    const [trace] = found;
    const call = trace?.roots[0];
    assert.equal(call?.service, "mac-cleanup-plugin");
    assert.equal(call?.children[0]?.name, "cleanup apply", "the CLI's command is the call's child");
  });
});
