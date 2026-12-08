// The Disk panel's layout that stays put and its bottom bar: the header's
// figures and the bar ↔ row hover link, each category row's activity (not
// measured, measuring, measured, cleaning) and the right column's total, the
// Clean button's sum, and the bottom bar while a cleaning goes (pause,
// resume, stop). The asks box is in plugin-disk-asks.test.ts.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { MeasureJobState, MeasureView, StepView } from "../plugin/src/rpc.ts";
import {
  activityOf,
  activityText,
  animates,
  cleanActivities,
  measuringKeys,
  phaseCategories,
} from "../plugin/src/gui/disk/activityModel.ts";
import {
  categoryRows,
  columnTotal,
  placeholderRows,
  stableRows,
} from "../plugin/src/gui/disk/categoryModel.ts";
import { type Flow, OVERVIEW, step } from "../plugin/src/gui/disk/flowModel.ts";
import { listRows } from "../plugin/src/gui/disk/listModel.ts";
import {
  figuresOf,
  headerFigures,
  hoverOf,
  linkedKey,
} from "../plugin/src/gui/disk/headerModel.ts";
import type { ProgressRun } from "../plugin/src/gui/disk/progressModel.ts";
import { barOf, type DockState } from "../plugin/src/gui/disk/dockBarModel.ts";
import { type Annex, annexOf, NO_ANNEX } from "../plugin/src/gui/disk/annexModel.ts";
import { type RunBar, runBarOf, runBarText } from "../plugin/src/gui/disk/runBarModel.ts";
import { diskBar } from "../plugin/src/gui/diskBar.ts";
import { ENGINE_SLICES } from "../plugin/src/gui/diskModel.ts";
import { volumeOf } from "./support/volume.ts";
import { GB } from "../src/text/bytes.ts";
import { runView, stepView } from "./support/views.ts";

const category = (
  name: MeasureView["categories"][number]["category"],
  bytes: number,
  reclaim: number,
) => ({
  category: name,
  bytes: bytes * GB,
  reclaimableBytes: reclaim * GB,
  potential: null,
  status: "Complete" as const,
  notes: [],
});

const view = (extra: Partial<MeasureView> = {}): MeasureView => ({
  snapshot: 4,
  takenAt: 1_000_000,
  durationSeconds: 30,
  expectedSeconds: 30,
  volume: volumeOf(100 * GB, 20 * GB),
  categories: [category("Repos", 30, 5), category("Docker", 10, 2), category("Apps", 20, 0)],
  projects: [],
  measuredBytes: 60 * GB,
  reclaimableBytes: 7 * GB,
  lastPhases: [],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: { id: "mac", label: "Mac" },
  tools: [],
  ...extra,
});

const all = (steps: ReadonlyArray<StepView>) => new Set(steps.map((one) => one.ref));

// The bottom bar's buttons for a run, the primary last (dockBarModel.ts).
const runButtons = (run: RunBar) => {
  const bar = barOf({ _tag: "Run", run }, NO_ANNEX);
  return [...bar.secondary, ...(bar.primary === null ? [] : [bar.primary])]
    .filter((one) => one.enabled)
    .map((one) => one.label);
};

describe("the header", () => {
  test("two short figures; used and purgeable only in the tooltip", () => {
    const volume = volumeOf(494.4 * GB, 55.3 * GB);
    const figures = figuresOf(view({ volume: { ...volume, purgeableBytes: 8.8 * GB } }), null);
    assert.ok(figures !== null);
    const words = headerFigures(figures);
    assert.equal(words.available, "55.3 GB available");
    assert.equal(words.total, "494.4 GB total");
    assert.match(
      words.tooltip,
      /^439\.1 GB used of 494\.4 GB · 55\.3 GB available \+ 8\.8 GB the system can purge/,
    );
  });

  test("before a measurement, the volume as the system says it; none when unreadable", () => {
    const figures = figuresOf(null, volumeOf(100 * GB, 40 * GB));
    assert.deepEqual(figures, { total: 100 * GB, used: 60 * GB, available: 40 * GB, purgeable: 0 });
    assert.equal(figuresOf(null, null), null);
    assert.equal(figuresOf(view({ volume: null }), volumeOf(1, 1)), null);
  });

  test("every category segment of the bar links to its row, purgeable to its own; the rest to none", () => {
    const rows = new Set<string>(listRows(view()).map((row) => row.key));
    for (const segment of diskBar(view())) {
      const key = linkedKey(segment.key);
      if (key === null) assert.ok(["used", "available"].includes(segment.key));
      else assert.ok(rows.has(key), `${segment.key} has a row`);
    }
    assert.equal(linkedKey("purgeable"), "Purgeable");
    assert.equal(linkedKey("available"), null);
  });

  test("hovering lights one up and dims the others; nothing hovered changes nothing", () => {
    assert.equal(hoverOf("Repos", "Repos"), "hot");
    assert.equal(hoverOf("Docker", "Repos"), "cold");
    assert.equal(hoverOf("available", "Repos"), "cold");
    assert.equal(hoverOf("Repos", null), null);
    assert.equal(hoverOf("purgeable", "Purgeable"), "hot");
    assert.equal(hoverOf("Repos", "Purgeable"), "cold");
  });
});

const job = (phases: Array<[string, "Pending" | "Running" | "Done"]>): MeasureJobState => ({
  _tag: "Running",
  startedAt: 0,
  expectedMs: 1000,
  phases: phases.map(([id, state]) => ({
    id,
    label: id,
    tool: null,
    state:
      state === "Running"
        ? { _tag: "Running", since: 0 }
        : state === "Done"
          ? { _tag: "Done", durationMs: 1, summary: null }
          : { _tag: "Pending" },
  })),
});

describe("the rows keep one layout", () => {
  test("before any measurement: the rows a measurement shows, without sizes", () => {
    const before = placeholderRows();
    const after = categoryRows(
      view({ categories: [...ENGINE_SLICES].map((key) => category(key, 1, 0)) }),
    );
    assert.deepEqual(
      before.map((row) => row.key),
      after.map((row) => row.key),
    );
    assert.ok(before.every((row) => row.size === "—" && row.reclaim._tag === "Unknown"));
    assert.equal(stableRows(null).length, before.length);
  });

  test("a category measures while its phase goes: the volume System, the survey the rest", () => {
    assert.deepEqual(phaseCategories("volume"), ["System"]);
    assert.ok(phaseCategories("survey").includes("Apps"));
    assert.ok(!phaseCategories("survey").includes("System"));
    assert.deepEqual(phaseCategories("survey:xcode"), ["DevTools"]);
    assert.deepEqual(phaseCategories("survey/homebrew"), ["Homebrew"]);
    assert.deepEqual(phaseCategories("survey:unknown-driver"), []);
    const keys = measuringKeys(
      job([
        ["volume", "Done"],
        ["survey:docker", "Running"],
        ["survey:xcode", "Done"],
      ]),
    );
    assert.deepEqual([...keys], ["Docker"]);
  });

  test("every row measures until the phases are listed; none once the job is idle", () => {
    assert.ok(measuringKeys(job([])).has("Repos"));
    assert.equal(measuringKeys({ _tag: "Idle" }).size, 0);
  });

  test("idle, measuring, measured, cleaning: only measuring and cleaning pulse", () => {
    const steps = [
      stepView("a", "Done", { category: "Repos" }),
      stepView("b", "Executing", { category: "Repos" }),
      stepView("c", "Approved", { category: "Docker" }),
      stepView("d", "Done", { category: "Apps", frees: 2 * GB }),
    ];
    const cleaning = cleanActivities(runView(steps, "Running", { paused: false }), all(steps));
    const input = { measured: true, known: true, measuring: new Set(["Cloud" as const]), cleaning };
    const repos = activityOf("Repos", input);
    assert.deepEqual(repos, { _tag: "Cleaning", done: 1, total: 2, freed: GB, paused: false });
    assert.equal(activityText(repos), "1 of 2 · freed 1.0 GB");
    assert.deepEqual(activityOf("Docker", input), { _tag: "Queued", total: 1 });
    assert.equal(activityText(activityOf("Apps", input)), "freed 2.0 GB");
    assert.deepEqual(activityOf("Cloud", input), { _tag: "Measuring" });
    assert.deepEqual(activityOf("Models", input), { _tag: "Measured" });
    assert.deepEqual(activityOf("Models", { ...input, measured: false }), { _tag: "Idle" });
    const pulsing = ["Repos", "Docker", "Apps", "Cloud", "Models"].filter((key) =>
      animates(activityOf(key as "Repos", input)),
    );
    assert.deepEqual(pulsing, ["Repos", "Cloud"]);
  });

  test("a paused cleaning pulses nothing", () => {
    const steps = [
      stepView("a", "Done", { category: "Repos" }),
      stepView("b", "Approved", { category: "Repos" }),
    ];
    const cleaning = cleanActivities(runView(steps, "Running", { paused: true }), all(steps));
    assert.equal(
      animates(
        activityOf("Repos", { measured: true, known: true, measuring: new Set(), cleaning }),
      ),
      false,
    );
  });
});

describe("totals", () => {
  test("the right column's total is the sum of the right column", () => {
    const rows = categoryRows(view());
    assert.equal(columnTotal(rows), "~7.0 GB");
    assert.equal(columnTotal(placeholderRows()), null);
    const partial = view({ categories: [{ ...category("Repos", 30, 5), status: "Partial" }] });
    assert.equal(columnTotal(categoryRows(partial)), "at least 5.0 GB");
  });
});

describe("the bottom bar while a cleaning goes", () => {
  const steps = [
    stepView("a", "Done", { driver: "xcode", driverLabel: "Xcode", freed: GB }),
    stepView("b", "Executing", { driver: "homebrew", driverLabel: "Homebrew" }),
  ];
  const acting = [
    {
      driver: "homebrew",
      driverLabel: "Homebrew",
      state: "Running" as const,
      done: 0,
      total: 1,
      freed: 0,
    },
  ];
  const going = (extra: Partial<ProgressRun> = {}): Flow => ({
    _tag: "Progress",
    run: runView(steps, "Running", { groups: acting, ...extra }),
    selected: all(steps),
  });

  test("before and as it starts: the selection's bar, then a loader", () => {
    assert.deepEqual(runBarOf(OVERVIEW), { _tag: "Select" });
    assert.equal(runBarText(runBarOf(step(OVERVIEW, { _tag: "Clean" }))), "Starting the cleanup…");
  });

  test("running: what is freed, the groups acting, Pause and Stop", () => {
    const bar = runBarOf(going());
    assert.equal(runBarText(bar), "Cleaning · freed 1.0 GB · Homebrew");
    assert.deepEqual(runButtons(bar), ["Pause", "Stop"]);
  });

  test("the server part's groups name what acts", () => {
    const groups = [
      {
        driver: "docker",
        driverLabel: "Containers",
        state: "Running" as const,
        done: 0,
        total: 1,
        freed: 0,
      },
    ];
    assert.equal(runBarText(runBarOf(going({ groups }))), "Cleaning · freed 1.0 GB · Containers");
  });

  test("Stop pressed: the bar says it at once, its controls off, until the server part answers", () => {
    const bar = runBarOf(going(), "Stop");
    assert.equal(runBarText(bar), "Stopping… · freed 1.0 GB");
    assert.deepEqual(runButtons(bar), []);
    assert.equal(
      runBarText(runBarOf(going({ paused: true }), "Resume")),
      "Resuming… · freed 1.0 GB",
    );
  });

  test("paused: Resume and Stop, whether its job still goes or ended", () => {
    assert.deepEqual(runButtons(runBarOf(going({ paused: true }))), ["Resume", "Stop"]);
    const ended = step(going({ paused: true }), {
      _tag: "Finished",
      run: runView(steps, "Interrupted", { paused: true }),
    });
    assert.equal(runBarOf(ended)._tag, "Paused");
    assert.equal(step(ended, { _tag: "Resumed" })._tag, "Progress");
  });

  test("done: what was freed, Measure now and Close; failed: why, and Close", () => {
    const done = step(going(), {
      _tag: "Finished",
      run: runView(
        [{ ...steps[0]! }, { ...steps[1]!, state: "Done", phase: "Done", freed: GB }],
        "Completed",
      ),
    });
    assert.equal(runBarText(runBarOf(done)), "Freed 2.0 GB");
    assert.deepEqual(runButtons(runBarOf(done)), ["Measure now", "Close"]);
    assert.equal(step(done, { _tag: "Back" }), OVERVIEW);
    const failed = step(going(), { _tag: "Fail", message: "measure again" });
    assert.deepEqual(runButtons(runBarOf(failed)), ["Close"]);
  });
});

// ---- after a run: emptying what it put in the Trash, from the bottom bar ------------------------

const TRASH = {
  line: "This cleanup put 3 items (12.0 MB) in the Trash.",
  button: "Empty 3 items from the Trash",
  confirm: "Delete the 3 items (12.0 MB) this cleanup put in the Trash, and nothing else in it?",
};

const DONE_TRASH: DockState = {
  _tag: "Run",
  run: { _tag: "Done", freed: 2 * GB, words: "2 of 2 done", putOff: 0, trash: TRASH },
};

const label = (one: { label: string; enabled: boolean; busy: boolean }) =>
  `${one.label}${one.enabled ? "" : " (off)"}${one.busy ? " (busy)" : ""}`;

const trashTable = (state: DockState, annex: Annex = NO_ANNEX) => {
  const bar = barOf(state, annex);
  return {
    text: bar.text,
    primary: bar.primary === null ? null : label(bar.primary),
    secondary: bar.secondary.map((one) => one.label),
  };
};

describe("after a run that put items in the Trash", () => {
  test("Empty N items from the Trash, then the annex says what goes and the bar confirms", () => {
    assert.deepEqual(trashTable(DONE_TRASH), {
      text: "Freed 2.0 GB",
      primary: "Empty 3 items from the Trash",
      secondary: ["Measure now", "Close"],
    });
    assert.match(barOf(DONE_TRASH, NO_ANNEX).detail ?? "", /put 3 items \(12\.0 MB\) in the Trash/);
    const asked = annexOf({ refusal: null, pending: null, asks: [], emptyTrash: TRASH.confirm });
    assert.deepEqual(asked, { _tag: "EmptyTrash", words: TRASH.confirm });
    assert.deepEqual(trashTable(DONE_TRASH, asked), {
      text: "Freed 2.0 GB",
      primary: "Delete for good",
      secondary: ["Cancel"],
    });
    assert.equal(barOf(DONE_TRASH, asked).primary?.look, "danger");
    assert.deepEqual(trashTable({ ...DONE_TRASH, emptying: true }, asked), {
      text: "Freed 2.0 GB",
      primary: "Delete for good (off) (busy)",
      secondary: ["Cancel"],
    });
  });
});
