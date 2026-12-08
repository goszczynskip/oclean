// The review's model: waiting steps grouped by what they do, what a selection
// would do, and warnings to show before deciding.
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  badges,
  continueLabel,
  decisionLabel,
  decidedLine,
  formatConfigChange,
  outcome,
  selectionOf,
  shortPath,
  showsConfigDiff,
  waitingGroups,
  withDecision,
} from "../plugin/src/gui/reviewModel.ts";
import type { RunView, StepView } from "../plugin/src/rpc.ts";
import { runView, stepView } from "./support/views.ts";

const step = (ref: string, kind: string, extra: Partial<StepView> = {}): StepView =>
  stepView(ref, "Proposed", {
    subject: `/Users/test/Workspace/${ref}`,
    kind,
    category: kind === "TrashApp" ? "Apps" : "Repos",
    consent: true,
    description: "",
    frees: 100,
    lastActivity: 0,
    ...extra,
  });

const run = (steps: ReadonlyArray<StepView>, extra: Partial<RunView> = {}): RunView =>
  runView(steps, "AwaitingConsent", {
    ref: "r1",
    createdAt: 0,
    configRevisionId: 1,
    latestConfigRevisionId: 1,
    ...extra,
  });

test("waiting steps group by kind; decided ones and empty groups are left out", () => {
  const groups = waitingGroups(
    run([
      step("s1", "RemoveWorktree"),
      step("s2", "TrashRepo"),
      step("s3", "TrashRepo", { state: "Done" }),
      step("s4", "TrashRepo", { frees: 50 }),
    ]),
  );
  assert.deepEqual(
    groups.map((group) => [group.kind, group.steps.map((s) => s.ref), group.frees]),
    [
      ["TrashRepo", ["s2", "s4"], 150],
      ["RemoveWorktree", ["s1"], 100],
    ],
  );
});

test("a selection counts what it frees and the worktrees that would lose changes", () => {
  const view = run([
    step("s1", "RemoveWorktree", { dirty: true }),
    step("s2", "RemoveWorktree"),
    step("s3", "TrashRepo", { frees: 50 }),
    step("s4", "TrashRepo", { state: "Done" }),
  ]);
  const all = selectionOf(view, new Set(["s1", "s2", "s3", "s4"]));
  assert.deepEqual(
    [all.steps.map((s) => s.ref), all.frees, all.losing],
    [["s1", "s2", "s3"], 250, 1],
  );
});

test("rows show the recorded decision; Continue says what it does with the decided ones", () => {
  const view = run([
    step("s1", "TrashRepo", { state: "Approved", decision: "Trash" }),
    step("s2", "RemoveWorktree", { state: "Approved", decision: "Trash" }),
    step("s3", "TrashRepo", { state: "Approved", decision: "Keep30" }),
    step("s4", "TrashRepo", { state: "Approved", decision: "Later" }),
    step("s5", "TrashRepo"),
  ]);
  assert.deepEqual(
    view.steps.map((s) => decisionLabel(s)),
    ["Trash", "Remove", "Keep 30 days", "Later", null],
  );
  assert.equal(
    continueLabel(view),
    "Continue: move 1 to the Trash, remove 1 worktree, keep 1, put off 1",
  );
  assert.equal(continueLabel(run([step("s5", "TrashRepo")])), "");
});

test("warnings become badges, and decided steps are counted", () => {
  assert.deepEqual(badges(step("s1", "TrashRepo", { dirty: true })), ["uncommitted changes"]);
  const decided = run([
    step("s1", "TrashRepo", { state: "Done" }),
    step("s2", "TrashRepo", { state: "Done" }),
    step("s3", "TrashRepo", { state: "Withdrawn" }),
    step("s4", "GitGc", { state: "Done", consent: false }),
  ]);
  assert.equal(decidedLine(decided), "2 done · 1 kept");
  assert.equal(shortPath("/Users/test/Workspace/a"), "~/Workspace/a");
});

test("a decision is told by what changed between the run before and after", () => {
  const before = run([
    step("s1", "TrashRepo", { frees: 1024 }),
    step("s2", "RemoveWorktree", { frees: 1024 }),
    step("s3", "TrashRepo", { state: "Approved", decision: "Keep30" }),
    step("s4", "TrashRepo", { state: "Approved", decision: "Later" }),
  ]);
  const after = run([
    step("s1", "TrashRepo", { frees: 1024, state: "Done" }),
    step("s2", "RemoveWorktree", { frees: 1024, state: "Done" }),
    step("s3", "TrashRepo", { state: "Withdrawn" }),
    step("s4", "TrashRepo", { state: "Withdrawn" }),
  ]);
  assert.equal(
    outcome(before, after),
    "Done: freed 2.0 KB: 1 repository in the Trash, 1 worktree removed; 1 kept; 1 put off to the next run.",
  );
  assert.equal(outcome(before, before), "Nothing changed.");
});

test("a decision shows on the named waiting steps before the CLI answers; finished steps keep theirs", () => {
  const before = run([
    step("s1", "TrashRepo"),
    step("s2", "TrashRepo", { state: "Approved", decision: "Keep30" }),
    step("s3", "TrashRepo", { state: "Done", decision: "Trash" }),
  ]);
  const marked = withDecision(before, new Set(["s1", "s2", "s3"]), "Later");
  assert.deepEqual(
    marked.steps.map((each) => [each.ref, each.state, each.decision]),
    [
      ["s1", "Approved", "Later"],
      ["s2", "Approved", "Later"],
      ["s3", "Done", "Trash"],
    ],
  );
  const cleared = withDecision(marked, new Set(["s2"]), null);
  assert.deepEqual(
    cleared.steps.map((each) => [each.ref, each.state, each.decision]),
    [
      ["s1", "Approved", "Later"],
      ["s2", "Proposed", null],
      ["s3", "Done", "Trash"],
    ],
  );
});

test("config changes read as one line each", () => {
  assert.equal(
    formatConfigChange({ _tag: "ThresholdChanged", field: "repos.archive_days", from: 90, to: 60 }),
    "repos.archive_days: 90 → 60",
  );
  assert.equal(
    formatConfigChange({ _tag: "PathChanged", field: "session_dir", from: null, to: "~/runs" }),
    "session_dir: (default) → ~/runs",
  );
  assert.equal(
    formatConfigChange({
      _tag: "ListChanged",
      field: "apps.keep",
      added: ["com.figma.Desktop"],
      removed: ["com.example.Old"],
    }),
    "apps.keep: +com.figma.Desktop, -com.example.Old",
  );
});

test("the config banner shows only for a waiting run whose config changed", () => {
  const configDiff = [
    { _tag: "ThresholdChanged" as const, field: "apps.unused_days" as const, from: 90, to: 30 },
  ];
  const changed = { configDiff, latestConfigRevisionId: 2 };
  assert.equal(showsConfigDiff(run([], changed)), true);
  assert.equal(showsConfigDiff(run([])), false);
  assert.equal(showsConfigDiff(run([], { ...changed, status: "Completed" })), false);
});
