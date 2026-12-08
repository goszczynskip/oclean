// The Disk panel's categories and selection, without UI: which categories
// are expanded in place and how much of a long list shows; a category's items
// sorted by size, filtered to what cleaning frees, with their few words and
// what each row can do; what the owner selects (whole categories or items,
// tri-state) and what it frees; and measuring that ends without the
// first-run card or an empty screen in between.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { MeasureJobState, MeasureView } from "../plugin/src/rpc.ts";
import { nextLimit, PAGE, pageOf, toggleOpen } from "../plugin/src/gui/disk/expandModel.ts";
import { badgeLabel } from "../plugin/src/gui/diskBadge.ts";
import {
  measuring,
  screenOf,
  track,
  type Tracked,
  UNKNOWN,
} from "../plugin/src/gui/measureTrack.ts";
import { volumeOf } from "./support/volume.ts";
import { GB } from "../src/text/bytes.ts";

const DAY = 86_400;
const NOW = 1_000 * DAY;

const view: MeasureView = {
  snapshot: 1,
  takenAt: NOW,
  durationSeconds: 60,
  expectedSeconds: 60,
  volume: volumeOf(100 * GB, 20 * GB),
  categories: [
    {
      category: "Apps",
      bytes: 5 * GB,
      reclaimableBytes: GB,
      potential: null,
      status: "Complete",
      notes: [],
    },
    {
      category: "Docker",
      bytes: 9 * GB,
      reclaimableBytes: 0,
      potential: { bytes: 4 * GB, reason: "" },
      status: "Complete",
      notes: [],
    },
  ],
  projects: [],
  measuredBytes: 14 * GB,
  reclaimableBytes: GB,
  lastPhases: [],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: { id: "mac", label: "Mac" },
  tools: [],
};

const measured = view;

// What the window saw, one answered request at a time (each asked and
// answered in turn; out-of-order answers are the loads oracle's).
type Seen =
  | { readonly _tag: "Loaded"; readonly view: MeasureView | null }
  | { readonly _tag: "LoadFailed" }
  | { readonly _tag: "Job"; readonly job: MeasureJobState };

const see = (state: Tracked, event: Seen) => {
  if (event._tag === "Job") {
    const asked = track(state, { _tag: "JobAsked", start: false });
    return track(asked.state, { _tag: "JobRead", seq: asked.seq, start: false, job: event.job });
  }
  const asked = track(state, { _tag: "ViewAsked" });
  return event._tag === "Loaded"
    ? track(asked.state, { _tag: "ViewRead", seq: asked.seq, view: event.view })
    : track(asked.state, { _tag: "ViewFailed", seq: asked.seq, message: "unreachable" });
};

const valueOf = (state: Tracked) =>
  state.view.load._tag === "Known" ? state.view.load.value : "not known";

const run = (events: ReadonlyArray<Seen>) => {
  let state: Tracked = UNKNOWN;
  const seen: Array<{ screen: string; measuring: boolean; reload: boolean }> = [];
  for (const event of events) {
    const next = see(state, event);
    state = next.state;
    seen.push({ screen: screenOf(state), measuring: measuring(state), reload: next.reload });
  }
  return seen;
};
const RUNNING: MeasureJobState = { _tag: "Running", phases: [], startedAt: 0, expectedMs: 1 };
// A job that succeeded is idle again.
const DONE: MeasureJobState = { _tag: "Idle" };

describe("before the first measurement", () => {
  test("the badge says the volume as the system says it, and that nothing was measured", () => {
    assert.equal(
      badgeLabel(null, false, volumeOf(460 * GB, 57 * GB)),
      "Disk · 57 GB free · not measured yet",
    );
    assert.equal(badgeLabel(undefined, false), "Disk");
  });
});

describe("measuring, as the panel shows it", () => {
  test("placeholders until the first answer; never the empty state while it loads", () => {
    assert.equal(screenOf(UNKNOWN), "Pending");
    assert.equal(screenOf(track(UNKNOWN, { _tag: "ViewAsked" }).state), "Pending");
  });

  test("the first measurement keeps measuring until its view is read, then swaps in one step", () => {
    const seen = run([
      { _tag: "Loaded", view: null },
      { _tag: "Job", job: RUNNING },
      { _tag: "Job", job: DONE },
      { _tag: "Loaded", view: measured },
    ]);
    assert.deepEqual(seen, [
      { screen: "FirstRun", measuring: false, reload: false },
      { screen: "FirstRun", measuring: true, reload: false },
      // Ended: every phase done, still measuring, the view is read again.
      { screen: "FirstRun", measuring: true, reload: true },
      { screen: "Measured", measuring: false, reload: false },
    ]);
  });

  test("a view read again unchanged keeps the one shown; a changed one replaces it", () => {
    // What is built from the view (each row) is rebuilt only when it is
    // another object: a rebuilt row loses its hover and its open tooltip.
    const shown = see(UNKNOWN, { _tag: "Loaded", view: measured }).state;
    const again = see(shown, { _tag: "Loaded", view: structuredClone(measured) }).state;
    assert.equal(valueOf(again), valueOf(shown));
    const polled = see(again, { _tag: "Job", job: DONE }).state;
    assert.equal(valueOf(polled), valueOf(shown));
    const changed = { ...measured, reclaimableBytes: 2 * GB };
    assert.equal(valueOf(see(polled, { _tag: "Loaded", view: changed }).state), changed);
    assert.equal(valueOf(see(polled, { _tag: "Loaded", view: null }).state), null);
  });

  test("a job seen only once it ended reads nothing again; a failed read stops settling", () => {
    assert.deepEqual(
      run([{ _tag: "Job", job: { _tag: "Failed", message: "x", at: 1, phases: [] } }]),
      [{ screen: "Pending", measuring: false, reload: false }],
    );
    const seen = run([
      { _tag: "Loaded", view: measured },
      { _tag: "Job", job: RUNNING },
      { _tag: "Job", job: DONE },
      { _tag: "LoadFailed" },
    ]);
    assert.deepEqual(seen.at(-2), { screen: "Measured", measuring: true, reload: true });
    assert.deepEqual(seen.at(-1), { screen: "Measured", measuring: false, reload: false });
  });
});

describe("categories expanded in place", () => {
  test("a click opens a category, a second closes it, and others stay as they were", () => {
    const one = toggleOpen(new Set<string>(), "Repos");
    const two = toggleOpen(one, "Apps");
    assert.deepEqual([...two].toSorted(), ["Apps", "Repos"]);
    const closed = toggleOpen(two, "Repos");
    assert.deepEqual([...closed], ["Apps"]);
    // The set it was given is left alone: Solid sees a new value.
    assert.deepEqual([...two].toSorted(), ["Apps", "Repos"]);
    assert.notEqual(closed, two);
  });

  test("a long list shows a page, then a page more per click, never past its end", () => {
    const rows = Array.from({ length: PAGE * 2 + 5 }, (_, index) => index);
    const first = pageOf(rows, PAGE);
    assert.deepEqual(first.shown, rows.slice(0, PAGE));
    assert.equal(first.hidden, PAGE + 5);
    assert.equal(first.more, PAGE);
    const second = pageOf(rows, nextLimit(PAGE));
    assert.equal(second.hidden, 5);
    assert.equal(second.more, 5);
    const last = pageOf(rows, nextLimit(nextLimit(PAGE)));
    assert.equal(last.shown.length, rows.length);
    assert.equal(last.hidden, 0);
    assert.equal(last.more, 0);
  });

  test("a short list shows whole, with nothing more to show", () => {
    const page = pageOf(["a", "b"], PAGE);
    assert.deepEqual(page.shown, ["a", "b"]);
    assert.equal(page.hidden, 0);
    assert.equal(page.more, 0);
  });
});
