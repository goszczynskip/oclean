// The step state machine: every state against every event, read as a table.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Result, Schema } from "effect";
import {
  AWAITING_OWNER,
  ENDED,
  type EventTag,
  type StepEvent,
  stateTags,
  targetOf,
  transition,
  UNDER_WAY,
} from "../src/domain/machine.ts";
import { processBlocker } from "../src/domain/blocker.ts";
import { Bytes, EpochSeconds } from "../src/domain/primitives.ts";
import {
  type Approval,
  type StateTag,
  type StepKind,
  type StepState,
  StepState as StepStateSchema,
} from "../src/domain/step.ts";

// A driver's step that removes nothing for good and loses no changes, doing `action`.
const doing = (
  action: string | null = null,
  more: { readonly destructive?: boolean; readonly losesChanges?: boolean } = {},
) => ({ action, destructive: false, losesChanges: false, ...more });

const at = EpochSeconds.make(1000);
const approval = { at, discardChanges: false, decision: "Trash" } as const;
const outcome = {
  freed: { _tag: "Measured", bytes: Bytes.make(2048) },
  note: "the remote branch was already gone",
} as const;
const blocker = processBlocker("Xcode");

const deciding = (extra: Partial<Approval>): StepEvent => ({
  _tag: "approve",
  approval: { ...approval, ...extra },
});

// One state of each tag, as the machine would have made it.
const sample: Record<StateTag, StepState> = {
  Pending: { _tag: "Pending" },
  Proposed: { _tag: "Proposed" },
  Approved: { _tag: "Approved", approval },
  Verifying: { _tag: "Verifying", approval },
  Executing: { _tag: "Executing", approval, startedAt: at },
  Done: { _tag: "Done", approval, startedAt: at, finishedAt: at, outcome },
  Failed: { _tag: "Failed", approval, startedAt: at, finishedAt: at, error: "boom" },
  Held: { _tag: "Held", approval, reason: "Xcode is running", blocker },
  Invalidated: { _tag: "Invalidated", approval: null, finishedAt: at, reason: "changed" },
  Withdrawn: { _tag: "Withdrawn", approval: null, finishedAt: at, reason: "Kept" },
};

const events: Record<EventTag, StepEvent> = {
  approve: { _tag: "approve", approval },
  revoke: { _tag: "revoke" },
  verify: { _tag: "verify" },
  requeue: { _tag: "requeue" },
  retry: { _tag: "retry" },
  hold: { _tag: "hold", reason: "Xcode is running", blocker },
  start: { _tag: "start", at },
  succeed: { _tag: "succeed", at, outcome },
  fail: { _tag: "fail", at, error: "boom" },
  invalidate: { _tag: "invalidate", at, reason: "changed" },
  withdraw: { _tag: "withdraw", at, reason: "Aborted" },
};

// The machine, as the owner would describe it. "-" means refused.
const expected: Record<StateTag, Record<EventTag, StateTag | "-">> = {
  Pending: {
    approve: "-",
    revoke: "-",
    verify: "Verifying",
    requeue: "-",
    retry: "-",
    hold: "-",
    start: "Executing",
    succeed: "-",
    fail: "-",
    invalidate: "Invalidated",
    withdraw: "-",
  },
  Proposed: {
    approve: "Approved",
    revoke: "-",
    verify: "-",
    requeue: "-",
    retry: "-",
    hold: "-",
    start: "-",
    succeed: "-",
    fail: "-",
    invalidate: "Invalidated",
    withdraw: "Withdrawn",
  },
  Approved: {
    approve: "-",
    revoke: "Proposed",
    verify: "Verifying",
    requeue: "-",
    retry: "-",
    hold: "-",
    start: "Executing",
    succeed: "-",
    fail: "-",
    invalidate: "Invalidated",
    withdraw: "Withdrawn",
  },
  Verifying: {
    approve: "-",
    revoke: "-",
    verify: "-",
    requeue: "Approved",
    retry: "-",
    hold: "Held",
    start: "Executing",
    succeed: "-",
    fail: "-",
    invalidate: "Invalidated",
    withdraw: "-",
  },
  Held: {
    approve: "-",
    revoke: "-",
    verify: "-",
    requeue: "-",
    retry: "Approved",
    hold: "-",
    start: "-",
    succeed: "-",
    fail: "-",
    invalidate: "Invalidated",
    withdraw: "Withdrawn",
  },
  Executing: {
    approve: "-",
    revoke: "-",
    verify: "-",
    requeue: "-",
    retry: "-",
    hold: "-",
    start: "-",
    succeed: "Done",
    fail: "Failed",
    invalidate: "-",
    withdraw: "-",
  },
  Done: {
    approve: "-",
    revoke: "-",
    verify: "-",
    requeue: "-",
    retry: "-",
    hold: "-",
    start: "-",
    succeed: "-",
    fail: "-",
    invalidate: "-",
    withdraw: "-",
  },
  Failed: {
    approve: "-",
    revoke: "-",
    verify: "-",
    requeue: "-",
    retry: "-",
    hold: "-",
    start: "-",
    succeed: "-",
    fail: "-",
    invalidate: "-",
    withdraw: "-",
  },
  Invalidated: {
    approve: "-",
    revoke: "-",
    verify: "-",
    requeue: "-",
    retry: "-",
    hold: "-",
    start: "-",
    succeed: "-",
    fail: "-",
    invalidate: "-",
    withdraw: "-",
  },
  Withdrawn: {
    approve: "-",
    revoke: "-",
    verify: "-",
    requeue: "-",
    retry: "-",
    hold: "-",
    start: "-",
    succeed: "-",
    fail: "-",
    invalidate: "-",
    withdraw: "-",
  },
};

const kindFor = (state: StateTag): StepKind =>
  state === "Pending" ? "DriverChore" : "DriverAction";
const isValidState = Schema.is(StepStateSchema);

describe("step machine", () => {
  for (const from of stateTags) {
    for (const event of Object.keys(events) as Array<EventTag>) {
      const want = expected[from][event];
      test(`${from} + ${event} → ${want === "-" ? "refused" : want}`, () => {
        const result = transition(kindFor(from), sample[from], events[event], doing());
        assert.equal(targetOf(from, event) ?? "-", want);
        if (want === "-") {
          assert.ok(Result.isFailure(result));
          return;
        }
        assert.ok(Result.isSuccess(result));
        assert.equal(result.success._tag, want);
        assert.ok(isValidState(result.success), "the new state has its fields");
      });
    }
  }

  test("an approval carries through to the outcome", () => {
    const executing = Result.getOrThrow(
      transition("DriverAction", sample.Approved, events.start, doing()),
    );
    const done = Result.getOrThrow(transition("DriverAction", executing, events.succeed, doing()));
    assert.deepEqual("approval" in done ? done.approval : undefined, approval);
    assert.equal(done._tag === "Done" ? done.startedAt : undefined, at);
  });

  test("only a worktree removal may discard changes", () => {
    const discarding: StepEvent = {
      _tag: "approve",
      approval: { at, discardChanges: true, decision: "Trash" },
    };
    // A driver's worktree removal, and no other driver action.
    assert.ok(
      Result.isSuccess(
        transition("DriverAction", sample.Proposed, discarding, doing("RemoveWorktree")),
      ),
    );
    assert.ok(
      Result.isFailure(transition("DriverAction", sample.Proposed, discarding, doing("TrashRepo"))),
    );
    assert.ok(
      Result.isFailure(
        transition("DriverChore", sample.Proposed, discarding, doing("RemoveWorktree")),
      ),
    );
  });

  test("a Destructive step is approved only confirmed, runs only confirmed, and only it is confirmed", () => {
    const destructive = doing("RemoveWorktree", { destructive: true });
    const plain: StepEvent = { _tag: "approve", approval };
    const confirmed: StepEvent = {
      _tag: "approve",
      approval: { ...approval, confirmDestructive: true },
    };
    assert.ok(Result.isFailure(transition("DriverAction", sample.Proposed, plain, destructive)));
    assert.ok(
      Result.isSuccess(transition("DriverAction", sample.Proposed, confirmed, destructive)),
    );
    assert.ok(
      Result.isFailure(transition("DriverAction", sample.Proposed, confirmed, doing("GitGc"))),
    );
    // Kept or put off, it needs no confirmation: nothing is removed.
    const later: StepEvent = { _tag: "approve", approval: { ...approval, decision: "Later" } };
    assert.ok(Result.isSuccess(transition("DriverAction", sample.Proposed, later, destructive)));
    // An approval from before confirmations never starts it.
    assert.ok(
      Result.isFailure(transition("DriverAction", sample.Approved, events.start, destructive)),
    );
    const ready: StepState = {
      _tag: "Approved",
      approval: { ...approval, confirmDestructive: true },
    };
    assert.ok(Result.isSuccess(transition("DriverAction", ready, events.start, destructive)));
  });
  test("only a step decided for the Trash waits for the owner, and goes back once answered", () => {
    const kept: StepState = { _tag: "Verifying", approval: { ...approval, decision: "Later" } };
    assert.ok(Result.isFailure(transition("DriverAction", kept, events.requeue, doing())));
    assert.ok(Result.isFailure(transition("DriverAction", kept, events.hold, doing())));
    const automatic: StepState = { _tag: "Verifying", approval: null };
    assert.ok(Result.isFailure(transition("DriverChore", automatic, events.requeue, doing())));
    assert.ok(Result.isFailure(transition("DriverChore", automatic, events.hold, doing())));
    const retried = Result.getOrThrow(
      transition("DriverAction", sample.Held, events.retry, doing()),
    );
    assert.deepEqual(retried, { _tag: "Approved", approval });
  });

  test("the states group into ended, waiting for the owner and under way, each once", () => {
    assert.deepEqual(ENDED, ["Done", "Failed", "Invalidated", "Withdrawn"]);
    assert.deepEqual(AWAITING_OWNER, ["Proposed", "Approved", "Held"]);
    assert.deepEqual(UNDER_WAY, ["Pending", "Verifying", "Executing"]);
    assert.deepEqual([...ENDED, ...AWAITING_OWNER, ...UNDER_WAY].toSorted(), stateTags.toSorted());
    // A step under way is moved by the process alone; the owner takes a
    // waiting one out of the run.
    for (const state of UNDER_WAY) assert.ok(targetOf(state, "withdraw") === undefined, state);
  });

  test("a step decided otherwise is never verified", () => {
    const later: StepState = { _tag: "Approved", approval: { ...approval, decision: "Later" } };
    assert.ok(Result.isFailure(transition("DriverAction", later, events.verify, doing())));
  });

  test("only the Trash needs consent beyond the decision, and the refusal says which", () => {
    const dirty = doing("RemoveWorktree", { destructive: true, losesChanges: true });
    const needs = (event: StepEvent) => {
      const moved = transition("DriverAction", sample.Proposed, event, dirty);
      return Result.isFailure(moved) ? (moved.failure.needs ?? "refused") : "ok";
    };
    for (const decision of ["Keep30", "Keep90", "KeepForever", "Later"] as const) {
      assert.equal(needs(deciding({ decision })), "ok", decision);
    }
    assert.equal(needs(deciding({ decision: "Trash" })), "discardChanges");
    assert.equal(
      needs(deciding({ decision: "Trash", discardChanges: true })),
      "confirmDestructive",
    );
    assert.equal(
      needs(deciding({ decision: "Trash", discardChanges: true, confirmDestructive: true })),
      "ok",
    );
  });
});
