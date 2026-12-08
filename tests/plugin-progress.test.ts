// A cleaning's progress grouped by driver (each step's phase, each group's
// state, counts and what it freed, which groups open by themselves, the run's
// totals). What a cleaning asks is in plugin-disk-dock.test.ts.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { StepView } from "../plugin/src/rpc.ts";
import {
  groupDetail,
  groupItems,
  type GroupState,
  groupStateOf,
  opensBy,
  type ProgressGroup,
  progressGroups,
} from "../plugin/src/gui/disk/progressGroups.ts";
import {
  countTotals,
  phasedSteps,
  type ProgressStep,
  totalsWords,
} from "../plugin/src/gui/disk/progressModel.ts";
import { GB } from "../src/text/bytes.ts";
import { runView, stepView } from "./support/views.ts";

const XCODE = {
  id: "app:com.apple.dt.Xcode",
  kind: "AppRunning",
  label: "Xcode is running",
  resolve: null,
} as const;

const all = (steps: ReadonlyArray<ProgressStep>) => new Set(steps.map((step) => step.ref));

const phases = (steps: ReadonlyArray<ProgressStep>) =>
  phasedSteps(runView(steps), all(steps)).map((entry) => entry.phase);

const xcode = (ref: string, state: StepView["state"], extra: Partial<ProgressStep> = {}) =>
  stepView(ref, state, { driver: "xcode", driverLabel: "Xcode", ...extra });

const brew = (ref: string, state: StepView["state"], extra: Partial<ProgressStep> = {}) =>
  stepView(ref, state, { driver: "homebrew", driverLabel: "Homebrew", ...extra });

// The state of a group of steps in these states, while another group acts.
const groupState = (...states: ReadonlyArray<StepView["state"]>): GroupState => {
  const steps = [
    brew("other", "Executing"),
    ...states.map((state, index) => xcode(`s${index}`, state)),
  ];
  const phased = phasedSteps(runView(steps), all(steps));
  return groupStateOf(phased.filter((entry) => entry.step.driver === "xcode"));
};

const refsOf = (group: ProgressGroup) => group.steps.map((entry) => entry.step.ref);

describe("a step's phase", () => {
  test("the server part's phase: a decided step waits until its driver verifies it", () => {
    assert.deepEqual(
      phases([stepView("a", "Done"), stepView("b", "Approved"), stepView("c", "Approved")]),
      ["Done", "Waiting", "Waiting"],
    );
    assert.deepEqual(phases([stepView("a", "Executing"), stepView("b", "Approved")]), [
      "Removing",
      "Waiting",
    ]);
  });

  test("the server part's phases are taken as they are, several groups at once", () => {
    assert.deepEqual(
      phases([xcode("a", "Executing"), brew("b", "Verifying"), brew("c", "Approved")]),
      ["Removing", "Verifying", "Waiting"],
    );
  });

  test("a step skipped for a blocker is blocked; skipped otherwise", () => {
    assert.deepEqual(
      phases([stepView("a", "Invalidated", { blocker: XCODE }), stepView("b", "Invalidated")]),
      ["Blocked", "Skipped"],
    );
    // A blocker on a step still to act changes nothing.
    assert.deepEqual(phases([stepView("a", "Approved", { blocker: XCODE })]), ["Waiting"]);
  });
});

describe("groups", () => {
  test("by driver, in the order the run reaches them", () => {
    const steps = [
      brew("a", "Done"),
      xcode("b", "Approved"),
      stepView("c", "Approved", { driver: "runtimes", driverLabel: "Runtimes" }),
      brew("d", "Approved"),
    ];
    const groups = progressGroups(runView(steps), all(steps));
    assert.deepEqual(
      groups.map((group) => [group.key, group.label, refsOf(group)]),
      [
        ["homebrew", "Homebrew", ["a", "d"]],
        ["xcode", "Xcode", ["b"]],
        ["runtimes", "Runtimes", ["c"]],
      ],
    );
  });

  test("only the chosen steps count", () => {
    const steps = [brew("a", "Done"), brew("b", "Withdrawn")];
    const groups = progressGroups(runView(steps), new Set(["a"]));
    assert.deepEqual(groups[0]?.steps.length, 1);
  });

  test("a group's state from its steps'", () => {
    assert.equal(groupState("Approved", "Approved"), "Waiting");
    assert.equal(groupState("Verifying", "Approved"), "Running");
    assert.equal(groupState("Done", "Approved"), "Running");
    assert.equal(groupState("Executing", "Approved"), "Running");
    assert.equal(groupState("Done", "Done"), "Done");
    assert.equal(groupState("Done", "Invalidated"), "Done");
    assert.equal(groupState("Done", "Failed"), "PartlyFailed");
    assert.equal(groupState("Failed", "Invalidated"), "Failed");
    assert.equal(groupState("Invalidated", "Withdrawn"), "Skipped");
  });

  test("blocked when some of its steps wait for a blocker, even next to a failure", () => {
    const steps = [
      xcode("a", "Done"),
      xcode("b", "Invalidated", { blocker: XCODE }),
      xcode("c", "Invalidated", { blocker: XCODE }),
      xcode("d", "Failed", { error: "in use" }),
    ];
    const [group] = progressGroups(runView(steps), all(steps));
    assert.equal(group?.state, "Blocked");
    assert.deepEqual(group?.blockers, [{ blocker: XCODE, steps: 2 }]);
  });

  test("running, failed and blocked groups open by themselves; waiting and finished ones stay closed", () => {
    assert.deepEqual(
      (["Waiting", "Running", "Done", "PartlyFailed", "Failed", "Blocked", "Skipped"] as const).map(
        (state) => opensBy(state),
      ),
      [false, true, false, true, true, true, false],
    );
  });

  test("groups acting side by side both run and both open", () => {
    const steps = [
      xcode("a", "Executing"),
      xcode("b", "Approved"),
      brew("c", "Executing"),
      brew("d", "Done"),
    ];
    const items = groupItems(progressGroups(runView(steps), all(steps)));
    assert.deepEqual(
      items.map((item) => [item.id, item.state, item.open]),
      [
        ["xcode", "Running", true],
        ["homebrew", "Running", true],
      ],
    );
    assert.deepEqual(
      items[0]?.children.map((child) => [child.state, child.detail]),
      [
        ["Running", "removing…"],
        ["Pending", "waiting · 1.0 GB"],
      ],
    );
  });

  test("a group's line: its counts and what it freed; before it starts, what waits", () => {
    const steps = [
      xcode("a", "Done", { freed: 2 * GB }),
      xcode("b", "Done", { outcome: { freedBytes: GB, note: null } }),
      xcode("c", "Invalidated", { detail: "in use since the measurement" }),
      xcode("d", "Invalidated", { blocker: XCODE }),
      xcode("e", "Failed", { error: "permission denied" }),
      brew("f", "Approved"),
      brew("g", "Approved"),
      stepView("h", "Executing", { category: "Runtimes" }),
    ];
    const groups = progressGroups(runView(steps), all(steps));
    assert.deepEqual(
      groups.map((group) => groupDetail(group)),
      [
        "2 of 5 done, 1 skipped, 1 blocked, 1 failed · freed 3.0 GB",
        "2 waiting · ~2.0 GB",
        "0 of 1 done",
      ],
    );
    const items = groupItems(groups);
    assert.deepEqual(
      items[0]?.children.map((child) => [child.state, child.detail]),
      [
        ["Done", "freed 2.0 GB"],
        ["Done", "freed 1.0 GB"],
        ["Skipped", "in use since the measurement"],
        ["Blocked", "Xcode is running"],
        ["Failed", "permission denied"],
      ],
    );
    assert.equal(items[0]?.state, "Blocked");
  });
});

describe("totals", () => {
  const steps = [
    xcode("a", "Done", { freed: 2 * GB }),
    xcode("b", "Invalidated", { blocker: XCODE }),
    xcode("c", "Failed"),
    brew("d", "Executing"),
  ];

  test("a group's totals counted from its chosen steps: a blocked step is skipped", () => {
    const totals = countTotals(phasedSteps(runView(steps), all(steps)));
    assert.deepEqual(totals, { freed: 2 * GB, done: 1, skipped: 1, failed: 1, waiting: 1 });
    assert.equal(totalsWords(totals), "1 of 4 done · 1 skipped · 1 failed");
  });
});
