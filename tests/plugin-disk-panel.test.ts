// The Disk panel's models: the stepper, the category rows (with what a source
// left off would free), the preview's selection and totals, the clean flow's
// states, the footer, and the titlebar's and bottom strip's icon and words.
// Measuring's phases are in plugin-measure-phases.test.ts, a cleaning's
// progress in plugin-progress.test.ts, its asks, the run bar and the rows'
// activity in plugin-disk-dock.test.ts.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { MeasureView } from "../plugin/src/rpc.ts";
import { combinedState, stepperRows } from "../plugin/src/gui/ui/stepperModel.ts";
import { categoryRows } from "../plugin/src/gui/disk/categoryModel.ts";
import {
  groupByCategory,
  initialSelection,
  type PreviewItem,
  totalsOf,
  warningsOf,
} from "../plugin/src/gui/disk/previewModel.ts";
import { type Flow, OVERVIEW, step } from "../plugin/src/gui/disk/flowModel.ts";
import { cleanSelection, runDecisions } from "../plugin/src/gui/disk/confirmModel.ts";
import { badgeLabel, badgeTitle, diskIconOf } from "../plugin/src/gui/diskBadge.ts";
import { volumeOf } from "./support/volume.ts";
import { GB } from "../src/text/bytes.ts";
import { runView, stepView } from "./support/views.ts";

const item = (kind: string, extra: Partial<PreviewItem> = {}): PreviewItem => ({
  ref: kind,
  safety: "Safe",
  due: true,
  kind,
  category: "Repos",
  subject: `/w/${kind}`,
  description: kind,
  frees: GB,
  dirty: false,
  decision: null,
  action: `a-${kind}`,
  mode: "Default",
  alternativeOf: null,
  preselect: false,
  details: null,
  risk: "Low",
  owner: "app",
  ...extra,
});

const pending = (id: string) => ({ id, label: id, detail: null, children: [] });

describe("the stepper", () => {
  test("the line fills up to the last finished row; icons by state", () => {
    const rows = stepperRows([
      { ...pending("a"), state: "Done" },
      { ...pending("b"), state: "Skipped" },
      { ...pending("c"), state: "Running" },
      { ...pending("d"), state: "Pending" },
    ]);
    assert.deepEqual(
      rows.map((row) => [row.icon, row.filled, row.last]),
      [
        ["check-small", true, false],
        ["dash", false, false],
        [null, false, false],
        [null, false, true],
      ],
    );
  });

  test("phases side by side: the line fills only between two finished rows", () => {
    const rows = stepperRows([
      { ...pending("volume"), state: "Done" },
      { ...pending("repos"), state: "Running" },
      { ...pending("apps"), state: "Done" },
      { ...pending("docker"), state: "Skipped" },
      { ...pending("simulators"), state: "Pending" },
      { ...pending("caches"), state: "Running" },
    ]);
    assert.deepEqual(
      rows.map((row) => [row.state, row.filled]),
      [
        ["Done", false],
        ["Running", false],
        ["Done", true],
        ["Skipped", false],
        ["Pending", false],
        ["Running", false],
      ],
    );
  });

  test("a failed row is danger, a pending one muted", () => {
    const [failed, waiting] = stepperRows([
      { ...pending("a"), state: "Failed" },
      { ...pending("b"), state: "Pending" },
    ]);
    assert.equal(failed?.icon, "circle-x");
    assert.equal(failed?.tone, "danger");
    assert.equal(waiting?.tone, "muted");
  });

  test("a row of several runs while any runs, and fails if any failed once all ended", () => {
    assert.equal(combinedState(["Pending", "Running"]), "Running");
    assert.equal(combinedState(["Done", "Pending"]), "Running");
    assert.equal(combinedState(["Pending", "Pending"]), "Pending");
    assert.equal(combinedState(["Done", "Failed"]), "Failed");
    assert.equal(combinedState(["Done", "Skipped"]), "Done");
    assert.equal(combinedState(["Skipped"]), "Skipped");
    assert.equal(combinedState(["Skipped", "Blocked"]), "Blocked");
    assert.equal(combinedState(["Done", "Blocked"]), "Done");
  });
});

const view = (extra: Partial<MeasureView> = {}): MeasureView => ({
  snapshot: 1,
  takenAt: 1_000_000,
  durationSeconds: 60,
  expectedSeconds: 60,
  volume: volumeOf(100 * GB, 20 * GB),
  categories: [
    {
      category: "Repos",
      bytes: 30 * GB,
      reclaimableBytes: 5 * GB,
      potential: null,
      status: "Complete",
      notes: [],
    },
    {
      category: "Docker",
      bytes: 10 * GB,
      reclaimableBytes: 0,
      potential: { bytes: 8 * GB, reason: "enable Docker in Settings" },
      status: "Complete",
      notes: [],
    },
    {
      category: "Simulators",
      bytes: 0,
      reclaimableBytes: 0,
      potential: null,
      status: "Unavailable",
      notes: ["no Xcode"],
    },
  ],
  projects: [],
  measuredBytes: 40 * GB,
  reclaimableBytes: 5 * GB,
  lastPhases: [],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: { id: "mac", label: "Mac" },
  tools: [],
  ...extra,
});

describe("category rows", () => {
  test("what cleaning frees now, else what including its source would, or why unavailable", () => {
    const rows = categoryRows(view());
    const byKey = new Map(rows.map((row) => [row.key, row.reclaim]));
    const repos = byKey.get("Repos");
    assert.equal(repos?._tag === "Frees" ? repos.text : null, "~5.0 GB");
    // A source the daily run leaves out: just the size, no "potential", no Enable.
    const docker = byKey.get("Docker");
    assert.equal(docker?._tag === "Frees" ? docker.text : null, "~8.0 GB");
    // A category no driver measures any more is no row, rather than "unavailable".
    assert.equal(byKey.has("Simulators"), false);
  });

  test("a category that frees nothing offers nothing", () => {
    const plain = view({
      categories: [
        {
          category: "Docker",
          bytes: GB,
          reclaimableBytes: 0,
          potential: null,
          status: "Complete",
          notes: [],
        },
      ],
    });
    assert.equal(categoryRows(plain)[0]?.reclaim._tag, "Nothing");
  });
});

describe("the preview's selection", () => {
  test("only what its driver ticks, Safe and due, starts ticked", () => {
    const selected = initialSelection([
      item("caches", { preselect: true }),
      item("offered", { preselect: true, due: false }),
      item("gone", { preselect: true, safety: "Destructive" }),
      item("asked", { preselect: false }),
      item("deeper", { preselect: true, mode: "Deeper", alternativeOf: "a-other" }),
    ]);
    assert.deepEqual([...selected], ["caches"]);
  });

  test("a waiting run's earlier Trash decision starts ticked, a keep does not", () => {
    const selected = initialSelection([
      item("TrashRepo", { decision: "Trash" }),
      item("TrashApp", { decision: "Keep30" }),
    ]);
    assert.deepEqual([...selected], ["TrashRepo"]);
  });

  test("totals count what is ticked", () => {
    const items = [
      item("GitGc", { frees: 2 }),
      item("Archive", { frees: 3 }),
      item("TrashRepo", { frees: 5 }),
    ];
    assert.deepEqual(totalsOf(items, new Set(["GitGc", "TrashRepo"])), { count: 2, bytes: 7 });
    assert.deepEqual(totalsOf(items, new Set()), { count: 0, bytes: 0 });
  });

  test("warnings say what is lost or seen by others", () => {
    assert.match(warningsOf(item("CleanCaches")).join(), /no longer runs/);
    assert.doesNotMatch(warningsOf(item("CleanCaches")).join(), /Mole/);
    assert.match(warningsOf(item("DeleteRemoteBranch")).join(), /everyone sees it/);
    assert.match(warningsOf(item("RemoveWorktree", { dirty: true })).join(), /Uncommitted/);
  });

  test("steps group by category in the bar's order", () => {
    const groups = groupByCategory(
      [
        item("TrashApp", { category: "Apps" }),
        item("GitGc"),
        item("CleanCaches", { category: "Caches" }),
      ],
      [],
    );
    assert.deepEqual(
      groups.map((group) => group.category),
      ["Apps", "Repos", "Caches"],
    );
  });
});

const through = (events: ReadonlyArray<Parameters<typeof step>[1]>, from: Flow = OVERVIEW) =>
  events.reduce((flow, event) => step(flow, event), from);

describe("the clean flow", () => {
  test("Clean goes straight to the run: Starting → Progress → Summary → Overview", () => {
    const starting = step(OVERVIEW, { _tag: "Clean" });
    assert.equal(starting._tag, "Starting");
    assert.equal(step(starting, { _tag: "Back" })._tag, "Starting", "a start cannot be left");
    const going = step(starting, {
      _tag: "Started",
      run: runView([stepView("s1", "Approved")], "AwaitingConsent"),
      selected: ["s1"],
    });
    assert.equal(going._tag, "Progress");
    assert.equal(step(going, { _tag: "Back" })._tag, "Progress", "a run going is waited for");
    const done = step(going, { _tag: "Finished", run: runView([stepView("s1", "Done")]) });
    assert.equal(done._tag, "Summary");
    assert.equal(step(done, { _tag: "Back" })._tag, "Overview");
  });

  test("a run the window did not start is followed once its ask is answered", () => {
    const stopped = runView([stepView("s1", "Pending"), stepView("s2", "Proposed")], "Interrupted");
    const followed = step(OVERVIEW, { _tag: "Follow", run: stopped, selected: ["s1"] });
    assert.deepEqual(followed, { _tag: "Progress", run: stopped, selected: new Set(["s1"]) });
    const finished = step(followed, { _tag: "Finished", run: stopped });
    assert.equal(finished._tag, "Summary");
    const other = { ...stopped, ref: "r2" };
    const next = step(finished, { _tag: "Follow", run: other, selected: ["s2"] });
    assert.equal(next._tag === "Progress" ? next.run.ref : null, "r2", "a summary gives way");
    assert.equal(step(OVERVIEW, { _tag: "Started", run: stopped, selected: [] }), OVERVIEW);
  });

  test("retrying a finished run's blocked steps goes on with the same run and steps", () => {
    const blocked = runView([stepView("s1", "Invalidated")]);
    const summary = through([
      { _tag: "Clean" },
      { _tag: "Started", run: blocked, selected: ["s1"] },
      { _tag: "Finished", run: blocked },
    ]);
    assert.equal(summary._tag, "Summary");
    const resumed = step(summary, { _tag: "Resumed" });
    assert.deepEqual(resumed, { _tag: "Progress", run: blocked, selected: new Set(["s1"]) });
    assert.equal(step(OVERVIEW, { _tag: "Resumed" }), OVERVIEW, "nothing to go on with");
  });

  test("a Clean the CLI refuses shows its reason instead of waiting on; Back leaves it", () => {
    const reason = "measurement 4 is 30 h old, older than 24 h: measure again";
    const failed = through([{ _tag: "Clean" }, { _tag: "Fail", message: reason }]);
    assert.deepEqual(failed, { _tag: "Failed", message: reason });
    assert.equal(step(failed, { _tag: "Back" })._tag, "Overview");
  });
});

const filled = (fraction: number) =>
  view({ volume: volumeOf(100 * GB, (1 - fraction) * 100 * GB) });

describe("the disk badge", () => {
  test("the drive's bar follows how full the disk is, at five levels", () => {
    assert.deepEqual(
      [0.3, 0.5, 0.69, 0.7, 0.85, 0.94, 0.95, 0.99].map((fraction) =>
        diskIconOf(filled(fraction), false),
      ),
      ["disk0", "disk1", "disk1", "disk2", "disk3", "disk3", "disk4", "disk4"],
    );
  });

  test("measuring sweeps; an unknown volume is the empty drive", () => {
    assert.equal(diskIconOf(filled(0.3), true), "diskMeasuring");
    assert.equal(diskIconOf(view({ volume: null }), false), "diskEmpty");
    assert.equal(diskIconOf(null, false), "diskEmpty");
  });

  test("the label is short and visible; the hover says more", () => {
    assert.equal(badgeLabel(view(), false), "Disk · 20 GB available · ~5.0 GB to reclaim");
    assert.equal(badgeLabel(null, false), "Disk · not measured yet");
    assert.equal(badgeLabel(view(), true), "Disk · measuring…");
    assert.equal(
      badgeTitle(view(), false, 1_000_000 + 3 * 3600),
      "20 GB available of 100 GB · ~5.0 GB to reclaim · measured 3 h ago",
    );
  });
});

describe("what Clean sends", () => {
  const items = [
    item("GitGc", { safety: "Safe" }),
    item("Uninstall", { safety: "Destructive" }),
    item("TrashLeftoverData", { safety: "Destructive" }),
    item("Archive", { safety: "Safe", decision: "Keep30" }),
  ];
  const ticked = new Set(["GitGc", "Uninstall"]);

  test("a ticked Destructive item not confirmed is sent for Later, never the Trash", () => {
    const state = { items, selected: ticked, confirmed: new Set<string>() };
    assert.deepEqual([...cleanSelection(state).run], ["GitGc"]);
    assert.deepEqual(cleanSelection(state).confirmed, []);
    assert.deepEqual(runDecisions(state), [
      { step: "GitGc", decision: "Trash" },
      { step: "Uninstall", decision: "Later" },
      { step: "TrashLeftoverData", decision: "Later" },
    ]);
  });

  test("a confirmed one goes to the Trash, named among the confirmed", () => {
    const state = { items, selected: ticked, confirmed: new Set(["Uninstall"]) };
    assert.deepEqual(cleanSelection(state).confirmed, ["Uninstall"]);
    const trashed = runDecisions(state).filter((entry) => entry.decision === "Trash");
    assert.deepEqual(
      trashed.map((entry) => entry.step),
      ["GitGc", "Uninstall"],
    );
  });
});
