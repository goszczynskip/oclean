// The Disk panel's small models: "x of y" in one form everywhere, where the
// "Why & what happens" tooltip opens (above its "?" near the bottom, never
// past the window's sides), pull requests and branches as GitHub shows them,
// the one risk icon, keeping an owner with Undo, the list's rows (the
// purgeable row of its own, muted rows never cleaned), a cleaning's figures
// per row, the new contract's fields decoded optionally, and "used by N
// repos".
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { MeasureView } from "../plugin/src/rpc.ts";
import { ENGINE_SLICES } from "../plugin/src/gui/diskModel.ts";
import { pullRequestOf } from "../plugin/src/gui/disk/contract.ts";
import {
  dismiss,
  expire,
  forget,
  keep,
  keptAs,
  keptNow,
  NO_KEEPS,
  SAVING,
  TOAST_MS,
  unkeep,
} from "../plugin/src/gui/disk/keepModel.ts";
import { listRows, PURGEABLE, rowRight, rowSub } from "../plugin/src/gui/disk/listModel.ts";
import { usedByOf } from "../plugin/src/gui/disk/toolsModel.ts";
import { categoryTree } from "../plugin/src/gui/disk/tree/build.ts";
import { ofText } from "../plugin/src/gui/disk/tree/figures.ts";
import { nodeRiskOf, prMarkOf, riskMarkOf, whereOf } from "../plugin/src/gui/disk/tree/marks.ts";
import { runFigureIn, runFigureOf, stepsByAction } from "../plugin/src/gui/disk/tree/runFigures.ts";
import { placeTip, TIP_WIDTH, tipWidth, withinOrigin } from "../plugin/src/gui/ui/tipPlace.ts";
import { GB } from "../src/text/bytes.ts";
import { app, FEAT, repo } from "./support/diskTree.ts";
import { runView, stepView } from "./support/views.ts";
import { volumeOf } from "./support/volume.ts";

describe("one form for every figure", () => {
  test("gigabytes with one decimal; a sliver as <0.1; nothing as 0", () => {
    assert.equal(ofText(1.24 * GB, 17.2 * GB), "1.2 of 17.2 GB");
    assert.equal(ofText(0, 17.2 * GB), "0 of 17.2 GB");
    assert.equal(ofText(20e6, 2 * GB), "<0.1 of 2.0 GB");
  });

  test("under a gigabyte, whole megabytes; a few bytes are at least 1 MB", () => {
    assert.equal(ofText(120e6, 640e6), "120 of 640 MB");
    assert.equal(ofText(10, 900), "1 of 1 MB");
    assert.equal(ofText(0, 0), "0 of 0 MB");
  });
});

describe("the tooltip's place", () => {
  const panel = { top: 0, left: 0, width: 800, height: 600 };
  const tip = { width: 380, height: 160 };

  test("under its ? when there is room", () => {
    assert.deepEqual(placeTip({ top: 100, bottom: 115, left: 200 }, tip, panel), {
      top: 121,
      left: 190,
      above: false,
    });
  });

  test("above it near the bottom, when there is more room there", () => {
    const place = placeTip({ top: 520, bottom: 535, left: 200 }, tip, panel);
    assert.equal(place.above, true);
    assert.equal(place.top, 520 - 6 - 160);
  });

  test("below when it fits nowhere but there is more room below; never past the sides", () => {
    const tall = { width: 380, height: 700 };
    assert.equal(placeTip({ top: 200, bottom: 215, left: 0 }, tall, panel).above, false);
    assert.equal(placeTip({ top: 100, bottom: 115, left: 0 }, tip, panel).left, 8);
    assert.equal(placeTip({ top: 100, bottom: 115, left: 780 }, tip, panel).left, 800 - 380 - 8);
  });

  test("inside a panel that starts right of the window's edge: by its ?, never past the panel", () => {
    const right = { top: 90, left: 620, width: 960, height: 870 };
    const first = placeTip({ top: 186, bottom: 202, left: 804 }, tip, right);
    assert.deepEqual(first, { top: 208, left: 794, above: false });
    const last = placeTip({ top: 930, bottom: 946, left: 1500 }, tip, right);
    assert.equal(last.above, true);
    assert.equal(last.top, 930 - 6 - 160);
    assert.equal(last.left, 620 + 960 - 380 - 8);
    const top = placeTip({ top: 95, bottom: 110, left: 640 }, { width: 380, height: 900 }, right);
    assert.ok(top.top >= right.top, "never above the panel's top");
  });

  test("placed in the box a transformed ancestor makes: the window's numbers less its corner", () => {
    const place = { top: 208, left: 794, above: false };
    assert.deepEqual(withinOrigin(place, { top: 0, left: 620 }), {
      top: 208,
      left: 174,
      above: false,
    });
    assert.deepEqual(withinOrigin(place, { top: 0, left: 0 }), place);
  });

  test("no wider than the panel allows", () => {
    assert.equal(tipWidth({ width: 1200, height: 1 }), TIP_WIDTH);
    assert.equal(tipWidth({ width: 300, height: 1 }), 284);
  });
});

describe("pull requests, branches and risk", () => {
  test("each state its number and words; the design system draws its octicon and colour", () => {
    const marks = (["open", "merged", "closed", "draft"] as const).map((state) =>
      prMarkOf({ number: 7, state, url: null }),
    );
    assert.deepEqual(
      marks.map((mark) => [mark?.state, mark?.text]),
      [
        ["open", "#7"],
        ["merged", "#7"],
        ["closed", "#7"],
        ["draft", "#7"],
      ],
    );
    assert.equal(marks[2]?.title, "Pull request #7 · closed without merging");
    assert.equal(prMarkOf(null), null);
  });

  test("a pull request in the panel's words, each state of the contract", () => {
    assert.deepEqual(pullRequestOf({ number: 42, state: "Merged", url: "u" }), {
      number: 42,
      state: "merged",
      url: "u",
    });
    assert.deepEqual(
      (["Open", "Draft", "Merged", "Closed"] as const).map(
        (state) => pullRequestOf({ number: 1, state, url: "u" })?.state,
      ),
      ["open", "draft", "merged", "closed"],
    );
    assert.equal(pullRequestOf(null), null);
  });

  test("where a branch is", () => {
    assert.deepEqual(
      (["local", "remote", "both"] as const).map((where) => whereOf(where)),
      ["local", "origin", "local + origin"],
    );
  });

  test("one risk icon: none for Low, orange for Medium, red for High or what removes for good", () => {
    assert.equal(riskMarkOf("Low", false), null);
    assert.equal(riskMarkOf("Medium", false)?.tone, "caution");
    assert.equal(riskMarkOf("High", false)?.tone, "danger");
    assert.equal(riskMarkOf("Low", true)?.tone, "danger");
    const [owner] = categoryTree("Repos", [repo], {
      now: 0,
      tools: [],
      keptOf: () => null,
    }).roots;
    const feat =
      owner?._tag === "Group"
        ? owner.children.find((one) => one.label === `worktree:${FEAT}`)
        : undefined;
    assert.match(
      feat === undefined ? "" : (nodeRiskOf(feat)?.title ?? ""),
      /1 uncommitted files are lost/,
    );
  });
});

describe("keeping an owner here", () => {
  const spotify = { key: "appFootprint/spotify", label: "Spotify" };
  const held = { by: "Hold", reason: "kept (hold)", listed: false } as const;
  const items = [
    app("appFootprint/spotify", "Spotify"),
    app("appFootprint/slack", "Slack", { kept: held }),
  ];
  const [shown, slack] = items;

  test("Ignore shows it kept at once, saving, then with the server's reason; Undo takes it back", () => {
    const kept = keep(NO_KEEPS, spotify, 1000);
    assert.deepEqual(shown === undefined ? null : keptNow(kept, shown), {
      by: "Config",
      reason: SAVING,
      listed: true,
    });
    assert.equal(kept.toast?.until, 1000 + TOAST_MS);
    const said = keptAs(kept, spotify.key, "kept by apps.keep in config.json");
    assert.equal(
      shown === undefined ? null : keptNow(said, shown)?.reason,
      "kept by apps.keep in config.json",
    );
    const back = unkeep(said, spotify.key);
    assert.equal(shown === undefined ? "" : keptNow(back, shown), null);
    assert.equal(back.toast, null);
  });

  test("refused, it is as before; the server's own read stands for the rest", () => {
    const refused = forget(keep(NO_KEEPS, spotify, 0), spotify.key);
    assert.equal(shown === undefined ? "" : keptNow(refused, shown), null);
    assert.deepEqual(slack === undefined ? null : keptNow(refused, slack), held);
  });

  test("the toast goes by itself, or when dismissed; the owner stays kept", () => {
    const kept = keep(NO_KEEPS, spotify, 0);
    assert.equal(expire(kept, TOAST_MS - 1).toast?.key, spotify.key);
    assert.equal(expire(kept, TOAST_MS).toast, null);
    assert.equal(shown === undefined ? null : keptNow(dismiss(kept), shown)?.by, "Config");
  });
});

const view = (purgeable: number): MeasureView => ({
  snapshot: 1,
  takenAt: 0,
  durationSeconds: 1,
  expectedSeconds: 1,
  volume: { ...volumeOf(100 * GB, 20 * GB), purgeableBytes: purgeable },
  // Every category a measurement shows; Apps 9 GB, the rest 1 GB.
  categories: [...ENGINE_SLICES].map((category) => ({
    category,
    bytes: category === "Apps" ? 9 * GB : GB,
    reclaimableBytes: 0,
    potential: null,
    status: "Complete" as const,
    notes: [],
  })),
  projects: [],
  measuredBytes: 14 * GB,
  reclaimableBytes: GB,
  lastPhases: [],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: { id: "mac", label: "Mac" },
  tools: [],
});

describe("the list's rows", () => {
  test("the same rows before and after a measurement; purgeable its own row before System", () => {
    const before = listRows(null).map((row) => row.key);
    const after = listRows(view(3 * GB)).map((row) => row.key);
    assert.deepEqual(before, after);
    assert.deepEqual(after.slice(-3), ["Unknown", PURGEABLE, "System"]);
    const purgeable = listRows(view(3 * GB)).find((row) => row.key === PURGEABLE);
    assert.deepEqual([purgeable?.size, purgeable?.muted], ["3.0 GB", true]);
  });

  test("a measurement that leaves System to the bar still has its row: what no category holds", () => {
    const shown = view(3 * GB);
    const without = {
      ...shown,
      categories: shown.categories.filter((entry) => entry.category !== "System"),
    };
    const rows = listRows(without);
    assert.deepEqual(
      rows.map((row) => row.key),
      listRows(null).map((row) => row.key),
    );
    // 80 GB used, 3 GB of it purgeable, 21 GB in the categories.
    assert.equal(rows.find((row) => row.key === "System")?.size, "56.0 GB");
  });

  test("unmeasured rows say —; muted ones are never cleaned; purgeable is macOS's own", () => {
    const rows = listRows(view(0));
    const of = (key: string) => rows.find((row) => row.key === key) ?? assert.fail(key);
    assert.equal(rowRight(of("Apps"), undefined, false)._tag, "Dash");
    assert.equal(rowRight(of("Unknown"), undefined, true)._tag, "Never");
    assert.equal(rowRight(of(PURGEABLE), undefined, true)._tag, "Purgeable");
    const apps = categoryTree("Apps", [app("a", "A")], { now: 0, tools: [], keptOf: () => null });
    assert.equal(rowRight(of("Apps"), apps, true)._tag, "Tree");
    assert.equal(rowSub(of("Apps"), apps, true), "9.0 GB on disk · 1 app");
    assert.equal(rowSub(of("Apps"), apps, false), "—");
  });
});

// A run's step as the server part sends it: done with what it freed, or
// failed with why.
const step = (ref: string, action: string, state: "Done" | "Failed", frees: number) =>
  stepView(ref, state, {
    action,
    frees,
    freed: state === "Done" ? frees : null,
    error: state === "Failed" ? "Docker is not running" : null,
  });

describe("a cleaning in the tree", () => {
  const apps = categoryTree("Apps", [app("a", "A"), app("b", "B")], {
    now: 0,
    tools: [],
    keptOf: () => null,
  });
  const run = runView([
    step("s1", "a:caches", "Done", 2 * GB),
    step("s2", "a:offline", "Failed", GB),
  ]);
  const steps = stepsByAction(run, new Set(["s1", "s2"]));

  test("each step by the action it runs, with its phase and why it failed", () => {
    assert.equal(steps.get("a:caches")?.phase, "Done");
    assert.equal(steps.get("a:offline")?.why, "Docker is not running");
  });

  test("a row shows what it freed of what was selected in it; one not in it, nothing", () => {
    const [a, b] = apps.roots.toSorted((x, y) => x.label.localeCompare(y.label));
    const figure = a === undefined ? null : runFigureOf(steps, a);
    assert.deepEqual(
      [figure?.freed, figure?.total, figure?.failed, figure?.finished],
      [2 * GB, 3 * GB, 1, true],
    );
    assert.equal(b === undefined ? "none" : runFigureOf(steps, b), null);
    assert.equal(runFigureIn(steps, apps.roots)?.total, 3 * GB);
  });
});

test("package managers and runtimes say how many repositories use their tools", () => {
  const tools = [
    { tool: "pnpm", repos: 14, idle: 3 },
    { tool: "npm", repos: 1, idle: 0 },
  ];
  assert.equal(usedByOf({ key: "packageManagers/pnpm" }, tools), "pnpm: used by 14 repos, 3 idle");
  assert.equal(
    usedByOf({ key: "runtimes/nvm" }, tools),
    "npm: used by 1 repo · pnpm: used by 14 repos, 3 idle",
  );
  assert.equal(usedByOf({ key: "appFootprint/com.x" }, tools), null);
});
