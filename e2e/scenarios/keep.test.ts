// Screenshots in e2e/artifacts/keep/.
// Owner decisions 2026-12-05: the Disk panel's header opens the plugin's settings; kept owners
// (config.json's keep lists, holds) show with a lock and why, at the end of their category in a
// greyed Kept group, closed until clicked; Ignore puts an owner in its driver's keep list, the one
// list the settings show as "Always keep" (an app by its icon and name), and Stop keeping takes it
// out again. Owner decision 2026-12-08: the settings show where each driver scans, its media and
// mounts, each added or removed in the draft and saved as the CLI reads them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, test } from "vitest";
import { APPS, KEPT } from "../fixtures/apps.ts";
import { assertNoRun } from "../support/calls.ts";
import { clickInRow, isLocked, keptGroup, lockTip, openKept } from "../support/kept.ts";
import { measure } from "../support/measuring.ts";
import { type Fixture, finish, startOnFixture } from "../support/scenario.ts";

const IGNORED = APPS[0] ?? assert.fail("the fixture has apps");

const appsKept = (config: string): ReadonlyArray<string> =>
  (JSON.parse(readFileSync(config, "utf8")) as { apps: { keep: ReadonlyArray<string> } }).apps.keep;

// apps.keep once the CLI wrote it (the panel shows the change at once, the file follows).
const appsKeptBecome = async (config: string, wanted: ReadonlyArray<string>) => {
  const until = Date.now() + 20_000;
  while (Date.now() < until && JSON.stringify(appsKept(config)) !== JSON.stringify(wanted)) {
    await sleep(250);
  }
  return appsKept(config);
};

const ALWAYS_KEEP = { selector: "h1, h2, h3, h4, span, div", text: "Always keep" };
const WHERE_SCAN = { selector: "h1, h2, h3, h4, span, div", text: "Where drivers scan" };

const reposMedia = (config: string): unknown =>
  (JSON.parse(readFileSync(config, "utf8")) as { repos: { media?: unknown } }).repos.media;

const reposMediaBecome = async (config: string, wanted: ReadonlyArray<string>) => {
  const until = Date.now() + 20_000;
  while (Date.now() < until && JSON.stringify(reposMedia(config)) !== JSON.stringify(wanted)) {
    await sleep(250);
  }
  return reposMedia(config);
};

describe("kept owners, and the one keep list", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startOnFixture("keep");
    await fixture.disk.open();
    await measure(fixture.disk);
  });

  afterAll(async () => {
    if (fixture === undefined) return;
    const errors = await finish(fixture);
    assert.deepEqual(errors, [], "the plugin wrote no errors to the console");
  });

  test("the header opens the plugin's settings, its Always keep lists among them", async () => {
    const { app, disk } = fixture;
    await app.page.screenshot("01-header", await disk.panelRect());
    await app.page.click({ selector: 'button[aria-label="Settings"]' });
    await app.page.waitForTarget(ALWAYS_KEEP, 30_000);
    await app.page.waitForTarget({ selector: "span", text: KEPT.name }, 30_000);
    await app.page.screenshot("02-settings");
    await disk.open();
  });

  test("a kept app and a kept repository wait closed in their category's Kept group", async () => {
    const { app, disk } = fixture;
    await disk.expand("Apps");
    const apps = (await disk.owners()).filter((one) => one.category === "Apps");
    assert.ok(!apps.some((one) => one.label === KEPT.name), `${KEPT.name} is not in the list`);
    const closed = await keptGroup(app.page, "Apps");
    assert.deepEqual([closed?.title, closed?.open, closed?.owners], ["Kept · 1", false, []]);
    await app.page.screenshot("03-kept-closed", await disk.panelRect());

    await openKept(app.page, "Apps");
    const open = await keptGroup(app.page, "Apps");
    assert.deepEqual(open?.owners, [
      { label: KEPT.name, disabled: true, tone: "muted", lock: true },
    ]);
    const tip = await lockTip(app.page, KEPT.name);
    assert.match(tip, /Kept\s*kept by apps\.keep in config\.json/, tip);
    assert.doesNotMatch(tip, /Unavailable/, "the lock says why once");
    await app.page.screenshot("04-kept-lock", await disk.panelRect());

    await disk.expand("Repos");
    await openKept(app.page, "Repos");
    const repos = await keptGroup(app.page, "Repos");
    assert.ok(
      repos?.owners.some((one) => one.label === "dotfiles" && one.lock && one.disabled),
      `dotfiles is kept: ${JSON.stringify(repos)}`,
    );
    assert.match(await lockTip(app.page, "dotfiles"), /kept by repos\.keep in config\.json/);
    await app.page.screenshot("05-kept-repo", await disk.panelRect());
  });

  test("Ignore keeps the app: it moves to Kept, and apps.keep has it", async () => {
    const { app, disk, world } = fixture;
    await disk.expand("Apps");
    await clickInRow(app.page, IGNORED.name, "Ignore");
    await app.page.waitFor(
      `[...document.querySelectorAll('[role="status"]')].some((el) => el.innerText.includes("${IGNORED.name} is kept"))`,
      "the toast",
    );
    await app.page.screenshot("06-ignored-toast", await disk.panelRect());
    await openKept(app.page, "Apps");
    assert.ok(await isLocked(app.page, IGNORED.name), `${IGNORED.name} is locked at once`);
    const group = await keptGroup(app.page, "Apps");
    assert.equal(group?.title, "Kept · 2");
    assert.ok(group?.owners.some((one) => one.label === IGNORED.name && one.lock));
    const written = await appsKeptBecome(world.config, [KEPT.bundleId, IGNORED.bundleId]);
    assert.deepEqual(written, [KEPT.bundleId, IGNORED.bundleId]);
    assert.match(await lockTip(app.page, IGNORED.name), /kept by apps\.keep in config\.json/);
    await app.page.screenshot("07-ignored-kept", await disk.panelRect());
  });

  test("the settings' Always keep list shows it by name; Stop keeping takes it out", async () => {
    const { app, disk, world } = fixture;
    await app.page.click({ selector: 'button[aria-label="Settings"]' });
    await app.page.waitForTarget(ALWAYS_KEEP, 30_000);
    await app.page.waitForTarget({ selector: "span", text: IGNORED.name }, 30_000);
    await app.page.reveal({ selector: "span", text: IGNORED.name });
    await app.page.screenshot("08-settings-kept");
    await disk.open();

    await disk.expand("Apps");
    await openKept(app.page, "Apps");
    await clickInRow(app.page, IGNORED.name, "Stop keeping");
    assert.ok(!(await isLocked(app.page, IGNORED.name)), `${IGNORED.name} is back in the list`);
    const back = await disk.owner(IGNORED.name);
    assert.ok(back.stops.length > 0, `${IGNORED.name} can be picked again`);
    assert.equal((await keptGroup(app.page, "Apps"))?.title, "Kept · 1");
    assert.deepEqual(await appsKeptBecome(world.config, [KEPT.bundleId]), [KEPT.bundleId]);
    await app.page.screenshot("09-unkept", await disk.panelRect());
    await assertNoRun(app, "keeping and un-keeping start no run");
  });

  test("the settings show where each driver scans; an external disk added for the repositories is saved", async () => {
    const { app, disk, world } = fixture;
    await app.page.click({ selector: 'button[aria-label="Settings"]' });
    await app.page.waitForTarget(WHERE_SCAN, 30_000);
    await app.page.reveal(WHERE_SCAN);
    await app.page.screenshot("10-settings-scan");
    assert.equal(reposMedia(world.config), undefined, "the fixture's config says nothing");
    await app.page.click({ selector: "button", text: "Removable" });
    await app.page.reveal(WHERE_SCAN);
    await app.page.screenshot("11-settings-scan-added");
    await app.page.click({ selector: "button", text: "Save" });
    assert.deepEqual(await reposMediaBecome(world.config, ["Local", "Removable"]), [
      "Local",
      "Removable",
    ]);
    await app.page.screenshot("12-settings-scan-saved");
    await disk.open();
    await assertNoRun(app, "choosing where a driver scans starts no run");
  });
});
