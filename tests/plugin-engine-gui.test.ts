// The Disk panel's models for the driver engine: two modes per item (never
// both; totals count the chosen one; Deeper never ticked in advance;
// `preselect` drives the rest), the Overview's mode choice, paths that need
// the owner's decision and the config.json patch that settles one, skipped
// drivers (the not-installed ones behind Show all), report-only notices with
// where to open them, and a waiting run's steps decoded with or without the
// driver fields.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { Config, MeasureView, RunView, StepView } from "../plugin/src/rpc.ts";
import { runView, stepView } from "./support/views.ts";
import {
  chooseMode,
  choicesOf,
  exclusive,
  modeOf,
  rowsTicked,
  toggleRows,
} from "../plugin/src/gui/disk/modesModel.ts";
import {
  initialSelection,
  itemsOfRun,
  labelsOf,
  modesOf,
  type PreviewItem,
  rowsOf,
  totalsOf,
} from "../plugin/src/gui/disk/previewModel.ts";
import { decisionsOf, skippedLines, withOwnership } from "../plugin/src/gui/disk/surveyModel.ts";
import { GB } from "../src/text/bytes.ts";

// A step of a waiting run as the server part sends it, with what a driver's
// step says besides (null for a legacy step).
const stepOf = (fields: Partial<StepView>): StepView =>
  stepView("s1", "Proposed", {
    subject: "/w/a",
    kind: "GitGc",
    category: "Repos",
    consent: true,
    description: "gc",
    frees: 1,
    ...fields,
  });

const waitingRun = (steps: ReadonlyArray<StepView>): RunView =>
  runView(steps, "AwaitingConsent", { ref: "r1", createdAt: 1 });

const item = (ref: string, extra: Partial<PreviewItem> = {}): PreviewItem => ({
  ref,
  safety: "Safe",
  due: true,
  kind: "DriverAction",
  category: "Apps",
  subject: `/Users/me/Library/Caches/${ref}`,
  description: ref,
  frees: GB,
  dirty: false,
  decision: null,
  action: `a-${ref}`,
  mode: "Default",
  alternativeOf: null,
  preselect: false,
  details: null,
  risk: "Low",
  owner: "Slack",
  ...extra,
});

// Slack: clear its caches (1 GB, ticked), or uninstall it (3 GB); pnpm: prune.
const slackCaches = item("slack-caches", { preselect: true, kind: "ClearCaches" });
const slackUninstall = item("slack-uninstall", {
  kind: "Uninstall",
  mode: "Deeper",
  alternativeOf: "a-slack-caches",
  preselect: true,
  frees: 3 * GB,
  risk: "Medium",
});
const pnpm = item("pnpm", { preselect: true, category: "Packages", frees: 2 * GB });
const items = [slackCaches, slackUninstall, pnpm];

describe("two modes per item", () => {
  test("a Deeper action is the row of the Default it replaces, not a row of its own", () => {
    const rows = rowsOf(items);
    assert.deepEqual(
      rows.map((row) => [row.ref, row.deeper?.ref ?? null]),
      [
        ["slack-caches", "slack-uninstall"],
        ["pnpm", null],
      ],
    );
    assert.deepEqual(modesOf(rows[0] ?? assert.fail()), {
      Default: "Clear caches",
      Deeper: "Uninstall",
    });
  });

  test("a Deeper action whose Default is not offered stands alone, still unticked", () => {
    const alone = item("vm", { mode: "Deeper", alternativeOf: "a-gone", preselect: true });
    assert.deepEqual(
      choicesOf([alone]).map((row) => row.main.ref),
      ["vm"],
    );
    assert.equal(initialSelection([alone]).size, 0);
  });

  test("choosing one mode drops the other; the totals count the chosen one", () => {
    const row = rowsOf(items)[0] ?? assert.fail();
    const start = initialSelection(items);
    assert.deepEqual([...start].toSorted(), ["pnpm", "slack-caches"]);
    assert.deepEqual(totalsOf(items, start), { count: 2, bytes: 3 * GB });
    const deeper = chooseMode(row, start, "Deeper");
    assert.ok(deeper.has("slack-uninstall") && !deeper.has("slack-caches"));
    assert.equal(modeOf(row, deeper), "Deeper");
    assert.deepEqual(totalsOf(items, deeper), { count: 2, bytes: 5 * GB });
    const back = chooseMode(row, deeper, "Default");
    assert.deepEqual([...back].toSorted(), ["pnpm", "slack-caches"]);
  });

  test("never both: a selection holding both keeps the Deeper one, and counts it once", () => {
    const both = new Set(["slack-caches", "slack-uninstall"]);
    assert.deepEqual([...exclusive(items, both)], ["slack-uninstall"]);
    assert.deepEqual(totalsOf(items, both), { count: 1, bytes: 3 * GB });
  });

  test("ticking a row keeps its mode; unticking drops both; a folder sees the row ticked", () => {
    const deeper = new Set(["slack-uninstall"]);
    assert.deepEqual([...toggleRows(items, deeper, ["slack-caches"], true)], ["slack-uninstall"]);
    assert.equal(toggleRows(items, deeper, ["slack-caches"], false).size, 0);
    assert.deepEqual([...rowsTicked(items, deeper)], ["slack-caches"]);
    const all = toggleRows(items, new Set(), ["slack-caches", "pnpm"], true);
    assert.deepEqual([...all].toSorted(), ["pnpm", "slack-caches"]);
  });
});

describe("what is ticked in advance", () => {
  test("as the driver's preselect says; never Deeper", () => {
    const off = item("leftover", {
      preselect: false,
      description: "Slack: leftover — recent leftover — tick to remove",
    });
    const selected = initialSelection([slackCaches, slackUninstall, off]);
    assert.deepEqual([...selected].toSorted(), ["slack-caches"]);
    assert.deepEqual(labelsOf(off), ["recent leftover — tick to remove"]);
    assert.deepEqual(labelsOf(slackCaches), []);
  });

  test("a waiting run's decision wins over preselect", () => {
    const kept = item("kept", { preselect: true, decision: "Keep30" });
    const chosen = item("chosen", { preselect: false, decision: "Trash" });
    assert.deepEqual([...initialSelection([kept, chosen])], ["chosen"]);
  });
});

const measured = (extra: Partial<MeasureView> = {}): MeasureView => ({
  snapshot: 1,
  takenAt: 1,
  durationSeconds: 1,
  expectedSeconds: 1,
  volume: null,
  categories: [
    {
      category: "Apps",
      bytes: 10 * GB,
      reclaimableBytes: 4 * GB,
      potential: null,
      status: "Complete",
      notes: [],
    },
  ],
  projects: [],
  measuredBytes: 10 * GB,
  reclaimableBytes: 4 * GB,
  lastPhases: [],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: { id: "mac", label: "Mac" },
  tools: [],
  ...extra,
});

const conflict = (path: string, decided: string | null) => ({
  path,
  bytes: 2 * GB,
  decided,
  candidates: [
    {
      driver: "homebrew",
      key: "brew",
      label: "Homebrew",
      actions: [{ kind: "Cleanup", risk: "Low" as const, frees: GB, why: "brew cleanup" }],
    },
    { driver: "devToolData", key: "x", label: "x", actions: [] },
  ],
});

describe("needs your decision", () => {
  test("only undecided paths wait, with what each candidate would do; none from an older CLI", () => {
    const rows = decisionsOf(
      measured({ conflicts: [conflict("/a", null), conflict("/b", "homebrew")] }),
    );
    assert.deepEqual(
      rows.map((row) => row.path),
      ["/a"],
    );
    assert.deepEqual(rows[0]?.candidates[0]?.actions, ["Cleanup · Low · 1.0 GB — brew cleanup"]);
    assert.equal(rows[0]?.candidates[1]?.label, "Developer tool data: x");
    assert.deepEqual(decisionsOf(measured()), []);
  });

  test("choosing writes ownership for that path and keeps everything else", () => {
    const config: Config = {
      repos: {
        roots: ["~/w"],
        archive_roots: [],
        archive_dir: "~/a",
        keep: [],
        delete: { paths: [], names: [] },
        archive_days: 1,
        worktree_days: 1,
        artifact_days: 1,
      },
      apps: { keep: [], unused_days: 1 },
      ownership: { "/old": "cloud" },
    };
    const patched = withOwnership(config, "/a", "homebrew");
    assert.deepEqual(patched.ownership, { "/old": "cloud", "/a": "homebrew" });
    assert.deepEqual({ ...patched, ownership: config.ownership }, config);
    const { ownership: _none, ...bare } = config;
    assert.deepEqual(withOwnership(bare, "/a", "x").ownership, { "/a": "x" });
  });
});

describe("skipped drivers", () => {
  const view = measured({
    skippedDrivers: [
      { driver: "docker", reason: "daemon not running", label: "Docker", installed: true },
      { driver: "colima", reason: "colima is not installed", label: "Colima", installed: false },
      { driver: "podman", reason: "unavailable", label: "Podman", installed: false },
    ],
  });

  test("installed but unavailable show; not installed only with Show all", () => {
    const some = skippedLines(view, false);
    assert.deepEqual(
      some.shown.map((row) => row.text),
      ["Docker: daemon not running"],
    );
    assert.equal(some.notInstalled, 2);
    assert.equal(skippedLines(view, true).shown.length, 3);
    assert.deepEqual(skippedLines(measured(), false), { shown: [], notInstalled: 0 });
  });

  test("a place no walk went into is always shown, with why", () => {
    const reason = "is a VM share (OrbStack, nfs): no driver works there";
    const lines = skippedLines(
      measured({ skippedPlaces: [{ path: "/Users/me/OrbStack", reason }] }),
      false,
    );
    assert.deepEqual(
      lines.shown.map((row) => row.text),
      [`/Users/me/OrbStack ${reason}`],
    );
  });
});

describe("a waiting run's steps, decoded", () => {
  test("a driver's step keeps its mode, risk, owner and details", () => {
    const run = waitingRun([
      stepOf({
        kind: "DriverAction",
        action: "x",
        mode: "Deeper",
        alternativeOf: "y",
        preselect: false,
        details: "removes the app",
        risk: "High",
        owner: "Slack",
      }),
    ]);
    const [one] = itemsOfRun(run);
    assert.deepEqual(
      [one?.mode, one?.alternativeOf, one?.risk, one?.owner, one?.details],
      ["Deeper", "y", "High", "Slack", "removes the app"],
    );
  });
});
