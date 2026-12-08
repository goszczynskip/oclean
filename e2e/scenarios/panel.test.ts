// Screenshots in e2e/artifacts/panel/.
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, test } from "vitest";
import { APPS, KEPT } from "../fixtures/apps.ts";
import type { ListLayout, Owner } from "../support/disk.ts";
import { assertNoRun, cliCalls } from "../support/calls.ts";
import { measure, measureWhen } from "../support/measuring.ts";
import { assertRepoRows } from "../support/rows.ts";
import { type Fixture, finish, startOnFixture } from "../support/scenario.ts";

const CATEGORIES = new Set(["Apps", "Repos", "Downloads", "Package managers", "Apple data"]);

const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;

const assertAligned = (layout: ListLayout) => {
  const { header, rows } = layout;
  for (const row of rows) {
    assert.ok(
      near(row.title.x, header.title.x, 2),
      `${row.label}'s title starts at ${row.title.x}, the "Category" header at ${header.title.x}`,
    );
    assert.ok(near(row.row.x, header.row.x, 0.5), `${row.label}'s row starts at ${row.row.x}`);
    assert.ok(
      near(row.row.x + row.row.width, header.row.x + header.row.width, 0.5),
      `${row.label}'s row ends at ${row.row.x + row.row.width}`,
    );
  }
};

const assertFiguresAligned = (layout: ListLayout) => {
  const right = layout.header.figure;
  assert.ok(right !== null, "the header names the figures' column");
  for (const row of layout.rows) {
    if (row.figure === null) continue;
    assert.ok(
      near(row.figure.x + row.figure.width, right.x + right.width, 2),
      `${row.label}'s figure ends at ${row.figure.x + row.figure.width}, the header's at ${right.x + right.width}`,
    );
  }
};

const byCategory = (owners: ReadonlyArray<Owner>) =>
  Map.groupBy(
    owners.filter((one) => one.stops.length >= 2),
    (one) => one.category,
  );

// Every owner's stops follow one order for its category: Safe first, a
// whole removal last.
const assertOneOrder = (category: string, owners: ReadonlyArray<Owner>) => {
  const order: Array<string> = [];
  for (const owner of owners) {
    const labels = owner.stops.map((stop) => stop.label);
    assert.equal(labels[0], "Safe", `${owner.label}'s first stop`);
    const whole = owner.stops.findIndex((stop) => stop.whole);
    assert.ok(
      whole === -1 || whole === labels.length - 1,
      `${owner.label}'s whole removal is last`,
    );
    for (const label of labels) if (!order.includes(label)) order.push(label);
    const positions = labels.map((label) => order.indexOf(label));
    assert.deepEqual(
      positions,
      positions.toSorted((a, b) => a - b),
      `${owner.label}'s stops ${labels.join(" | ")} follow ${category}'s order ${order.join(" | ")}`,
    );
  }
};

const looks = (stop: Owner["stops"][number]) =>
  JSON.stringify([stop.color, stop.background, stop.border, stop.fontWeight]);

// Owner decision 2026-12-05: a way withheld is shown, greyed, with why.
const withheldWays = async (fixture: Fixture) => {
  const { app, disk } = fixture;
  // A kept owner shows locked in its category's Kept group instead (scenario keep).
  for (const [owner, way, why] of [["shop-api", "Remove repo", "has linked worktrees"]] as const) {
    const shown = await disk.owner(owner);
    const stop = shown.stops.find((one) => one.label === way);
    assert.ok(stop !== undefined, `${owner} shows its ${way}`);
    assert.ok(stop.disabled && stop.whole, `${owner}'s ${way} is greyed`);
    assert.ok(
      shown.stops.filter((one) => one !== stop).every((one) => !one.disabled),
      `${owner}'s other stops can be picked`,
    );
    const tip = await disk.tooltipText(owner);
    assert.ok(tip.includes(`${way} Unavailable: ${why}`), `${owner}'s ? says why: ${tip}`);
    await app.page.screenshot(`09-withheld-${owner}`, await disk.panelRect());
  }
};

// Owner decision 2026-12-05: Y is the most a row frees by any of its ways.
const mostBeforeAnyPick = async (fixture: Fixture) => {
  const owners = await fixture.disk.owners();
  const leftovers = owners.find(
    (one) => one.stops.length === 1 && one.stops[0]?.label === "Remove leftovers",
  );
  assert.ok(leftovers !== undefined, "the gone app's leftovers are an owner");
  assert.match(leftovers.figure, /^0 of [1-9]\d* MB$/, `${leftovers.label}: ${leftovers.figure}`);
  for (const one of owners) {
    assert.doesNotMatch(one.figure, /^\d+(\.\d+)? [KMG]?B$/, `${one.label} reads X of Y`);
  }
};

// Owner decision 2026-12-05: a category's depth for all its owners.
const categoryDepths = async (fixture: Fixture) => {
  const { app, disk } = fixture;
  await disk.scrollTo('[aria-label="Categories"]', "start");
  const depth = await disk.categoryDepth("Apps");
  assert.deepEqual(
    depth.options.map((one) => one.label),
    // The fixture's apps: Safe, and their whole removals (Delete app,
    // Remove leftovers), called plainly as they differ.
    ["None", "Safe", "Remove"],
    "None, then the apps' stops in depth order",
  );
  assert.equal(depth.lit, "None", "nothing picked: None");
  await disk.chooseCategoryDepth("Apps", "Safe");
  const apps = (await disk.owners()).filter((one) => one.category === "Apps");
  for (const one of apps.filter((owner) => owner.stops.some((stop) => stop.label === "Safe"))) {
    assert.equal(one.stops.find((stop) => stop.checked)?.label, "Safe", `${one.label} at Safe`);
  }
  await disk.chooseCategoryDepth("Apps", "Remove");
  const removed = (await disk.owners()).filter((one) => one.category === "Apps");
  const lit = (label: string) =>
    removed.find((one) => one.label === label)?.stops.find((stop) => stop.checked)?.label;
  assert.equal(lit(APPS[0]?.name ?? ""), "Delete app", "an app goes whole");
  assert.ok(
    !removed.some((one) => one.label === KEPT.name),
    "the kept app is never put in: it waits in the Kept group",
  );
  assert.match(await disk.settledFooter(), /Clean \S+ of \S+/);
  await app.page.screenshot("10-category-remove", await disk.panelRect());
  await disk.chooseStop(APPS[0]?.name ?? "", "Safe");
  assert.equal((await disk.categoryDepth("Apps")).lit, null, "one app changed: mixed");
  await app.page.screenshot("11-category-mixed", await disk.panelRect());
  await disk.chooseCategoryDepth("Apps", "None");
  assert.ok(
    (await disk.owners()).every((one) => one.category !== "Apps" || one.checked === "false"),
    "None takes every app out",
  );
};

// A second measurement: the header says the estimate in the place where it
// says how old the measurement is (the same box), then how old it is; the
// icons are not asked again. Screenshots 09 and 10.
const measureAgain = async ({ app, disk }: Fixture) => {
  const slot = { selector: "[data-measure-when]" };
  const idleSlot = await app.page.rect(slot);
  let measuringSlot = idleSlot;
  let shotSaid = "";
  const said = await measure(disk, async () => {
    measuringSlot = await app.page.rect(slot);
    await app.page.screenshot("09-measuring-estimate", await disk.panelRect());
    shotSaid = await measureWhen(app.page);
  });
  assert.match(shotSaid, /^Measuring · /, "the screenshot shows the header measuring");
  assert.deepEqual(measuringSlot, idleSlot, "the header's text keeps its box while measuring");
  assert.deepEqual(await app.page.rect(slot), idleSlot, "and after");
  assert.ok(said.length > 0, "the header said something while measuring");
  for (const text of said) {
    assert.match(
      text,
      /^Measuring · (about \S+ (s|min)|longer than the usual \S+ (s|min)) · \d+:\d\d so far$/,
    );
  }
  assert.equal(await measureWhen(app.page), "Measured just now");
  await app.page.screenshot("10-measured-ago", await disk.panelRect());
  assert.equal(
    (await iconCalls(app)).length,
    1,
    "the apps' icons, remembered, are not asked again",
  );
};

// The CLI calls that read app icons.
const iconCalls = async (app: Fixture["app"]) =>
  (await cliCalls(app)).filter((call) => call.command === "app-icon");

describe("the Disk panel on the fixture", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startOnFixture("panel");
    await fixture.disk.open();
  });

  afterAll(async () => {
    if (fixture === undefined) return;
    const errors = await finish(fixture);
    assert.deepEqual(errors, [], "the plugin wrote no errors to the console");
  });

  test("before measuring: every category, titles in the header's column", async () => {
    const { app, disk } = fixture;
    const layout = await disk.layout();
    const labels = new Set(layout.rows.map((row) => row.label));
    for (const category of CATEGORIES) assert.ok(labels.has(category), `a row for ${category}`);
    await app.page.screenshot("01-before-measure");
    await app.page.screenshot("01-before-measure-panel", await disk.panelRect());
    assertAligned(layout);
    assertFiguresAligned(layout);
  });

  test("measuring fills in the fixture's owners; the first says only how long it has run", async () => {
    const { app, disk } = fixture;
    const said = await measure(disk);
    assert.ok(said.length > 0, "the header said something while measuring");
    for (const text of said) assert.match(text, /^Measuring · \d+:\d\d so far$/);
    assert.equal(await measureWhen(app.page), "Measured just now");
    const measured = Date.now();
    await disk.expand("Apps");
    await disk.expand("Repos");
    const owners = new Set((await disk.owners()).map((one) => one.label));
    for (const one of APPS) assert.ok(owners.has(one.name), `the app ${one.name}`);
    for (const repo of ["shop-api", "blog", "test-sandbox"]) {
      assert.ok(owners.has(repo), `the repository ${repo}`);
    }
    await disk.waitForIcons(APPS.map((one) => one.name));
    const iconsAfter = Date.now() - measured;
    await disk.scrollTo('[aria-label="Categories"]', "start");
    await app.page.screenshot("02-measured-apps-repos");
    assertAligned(await disk.layout());
    // Expanding two categories and finding their owners takes a few
    // seconds; the icons are there by then (one CLI call, asked before the
    // Apps row opened).
    assert.ok(iconsAfter < 8_000, `the icons showed ${iconsAfter} ms after the measurement`);
    const asked = await iconCalls(app);
    assert.equal(asked.length, 1, "the icons are asked of the CLI once, for all the apps");
    for (const one of APPS) {
      assert.ok(
        asked[0]?.args.some((arg) => arg.endsWith(`/${one.bundleId}`)),
        `${one.name}'s icon is in that call`,
      );
    }
  });

  test("depth stops: one order per category, whole removals look alike", async () => {
    const owners = await fixture.disk.owners();
    for (const [category, group] of byCategory(owners)) assertOneOrder(category, group);
    const stops = owners.flatMap((owner) => owner.stops);
    // Unlit stops: a lit one looks lit, whatever it is.
    const whole = stops.filter((stop) => stop.whole && !stop.checked);
    assert.ok(whole.length >= 3, "whole removals are offered (Delete app, Remove repo)");
    const lookOfWhole = new Set(whole.map((stop) => looks(stop)));
    assert.equal(lookOfWhole.size, 1, "every whole removal looks the same");
    const parts = stops.filter((stop) => !stop.whole && !stop.checked);
    assert.ok(
      parts.every((stop) => stop.color !== whole[0]?.color),
      "only whole removals carry their colour",
    );
  });

  test("switching a stop changes the owner's figure and the Clean button", async () => {
    const { app, disk } = fixture;
    const app0 = APPS[0]?.name ?? "";
    await disk.tick(app0);
    const safe = await disk.owner(app0);
    const safeFooter = await disk.settledFooter();
    await disk.chooseStop(app0, "Delete app");
    const deeper = await disk.owner(app0);
    const deeperFooter = await disk.settledFooter();
    await app.page.screenshot("03-delete-app-stop", await disk.panelRect());
    assert.notEqual(deeper.figure, safe.figure, `${app0}'s "x of y" follows the stop`);
    assert.notEqual(deeperFooter, safeFooter, "the Clean button follows the stop");
    assert.match(deeperFooter, /Clean \S+ of \S+/);
    await disk.chooseStop(app0, "Safe");
    assert.equal((await disk.owner(app0)).figure, safe.figure, "back at Safe, the same figure");
    await disk.tick(app0);
  });

  test("the ? tooltip opens by its ? and stays inside the panel, near the bottom too", async () => {
    const { app, disk } = fixture;
    const owners = await disk.owners();
    const first = owners[0]?.label ?? "";
    const last = owners.at(-1)?.label ?? "";
    const shown = [];
    for (const [name, owner, at] of [
      ["04-tooltip-top", first, "below"],
      ["05-tooltip-bottom", last, "above"],
    ] as const) {
      const placed = await disk.tooltipOf(owner);
      await app.page.screenshot(name, placed.panel);
      shown.push({ owner, at, ...placed });
    }
    for (const { owner, at, anchor, tip, panel } of shown) {
      assert.ok(
        tip.x >= panel.x - 0.5 && tip.x + tip.width <= panel.x + panel.width + 0.5,
        `${owner}'s tooltip fits across: ${tip.x}..${tip.x + tip.width} in ${panel.x}..${panel.x + panel.width}`,
      );
      assert.ok(
        tip.y >= panel.y - 0.5 && tip.y + tip.height <= panel.y + panel.height + 0.5,
        `${owner}'s tooltip fits down: ${tip.y}..${tip.y + tip.height} in ${panel.y}..${panel.y + panel.height}`,
      );
      assert.ok(
        anchor.x >= tip.x && anchor.x + anchor.width <= tip.x + tip.width,
        `${owner}'s tooltip spans its ?: ${tip.x}..${tip.x + tip.width}, the ? at ${anchor.x}`,
      );
      assert.ok(near(tip.x, anchor.x - 10, 1), `${owner}'s tooltip starts by its ?`);
      const gap =
        at === "below" ? tip.y - (anchor.y + anchor.height) : anchor.y - (tip.y + tip.height);
      assert.ok(near(gap, 6, 1.5), `${owner}'s tooltip opens ${at} its ?, ${gap} px away`);
    }
  });

  test("hovering a row lights its bar segment, and the other way round", async () => {
    const { app, disk } = fixture;
    await disk.scrollTo('[aria-label="Categories"]', "start");
    const layout = await disk.layout();
    const apps = layout.rows.find((row) => row.label === "Apps");
    assert.ok(apps !== undefined);
    await app.page.input([{ _tag: "MouseMove", x: apps.title.x + 2, y: apps.title.y + 2 }]);
    await app.page.waitFor(
      `document.querySelector('[role="img"] [data-category="Apps"]')?.dataset.hover === "hot"`,
      "the Apps segment to light up",
    );
    assert.equal(await disk.segmentHover("Repos"), "cold", "the other segments dim");
    await app.page.screenshot("06-hover-row", await disk.panelRect());
    // The widest segment: the fixture's own are a sliver of the whole disk.
    const segment = await disk.widestSegment();
    assert.ok(segment !== null, "the bar has category segments");
    const { rect, category } = segment;
    const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    await app.page.input([{ _tag: "MouseMove", ...centre }]);
    await app.page.waitFor(
      `document.querySelector('[role="img"] [data-category="${category}"]')?.dataset.hover === "hot"`,
      `the ${category} segment to light up`,
    );
    assert.equal(await disk.rowHot(category), "true", `the ${category} row lights up`);
    await app.page.screenshot("07-hover-bar", await disk.panelRect());
  });

  test("a repository's archive and git gc ride with its stops; no checkbox removes a repository", async () => {
    const { app, disk } = fixture;
    // blog, idle: Safe (with git gc) | Remove repo (with the archive);
    // the active todo-app: its only stop removes it, so its checkbox cannot.
    for (const repo of ["blog", "todo-app"]) {
      const rows = await disk.holdings(repo);
      assert.ok(rows.length > 0, `${repo} holds rows`);
      assertRepoRows(repo, rows);
    }
    const todo = await disk.owner("todo-app");
    assert.deepEqual(
      todo.stops.map((stop) => [stop.label, stop.whole]),
      [["Remove repo", true]],
      "todo-app's removal is offered on its own segment",
    );
    assert.equal(await disk.checkable("todo-app"), false, "todo-app's checkbox cannot remove it");
    await disk.scrollTo('button[aria-label="Show what blog holds"]', "start");
    await app.page.screenshot("08-repo-rows", await disk.panelRect());
    await disk.tick("blog");
    const blog = await disk.owner("blog");
    assert.equal(blog.stops.find((stop) => stop.checked)?.label, "Safe", "blog goes in at Safe");
    await disk.tick("blog");
  });

  test("a blocked repository's Remove repo is greyed, the ? says why", () => withheldWays(fixture));

  test("every row's could free counts its whole removal before anything is picked", () =>
    mostBeforeAnyPick(fixture));

  test("a category's depth puts every app at once, never a way withheld, mixed once one differs", () =>
    categoryDepths(fixture));

  test("measuring, picking and switching stops ask the CLI, and never start a run", async () => {
    const { app } = fixture;
    const commands = new Set((await cliCalls(app)).map((call) => call.command));
    assert.ok(
      commands.has("measure"),
      `the panel measured through the CLI: ${[...commands].join(", ")}`,
    );
    await assertNoRun(app, "only Clean starts one");
  });

  test("measuring again says how long it should take, then how old the measurement is", () =>
    measureAgain(fixture));
});
