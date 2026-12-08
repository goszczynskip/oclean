// The step machine and the owner's consent (laws M1–M4): on generated steps
// (a chore or a step that waits, from a measurement or not, Destructive or
// not, a worktree with uncommitted changes or not, or whose facts cannot be
// read) and any sequence of events, a step that waits acts only after the owner decided it for the
// Trash and that decision still stands, a Destructive one only confirmed,
// one that loses uncommitted changes (or may: its facts unreadable) only
// with the owner's agreement to lose them, and an ended step (done, failed, invalidated, withdrawn) never moves.
import { type Arbitrary, array, boolean, constantFrom, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import {
  type Event as ModelEvent,
  initial,
  type ModelStep,
  move,
  type Traits,
} from "../support/oracle/machineModel.ts";
import { Result } from "effect";
import type { StepEvent } from "../../src/domain/machine.ts";
import type { EpochSeconds } from "../../src/domain/primitives.ts";
import type { StepSpec, StepState } from "../../src/domain/step.ts";

type Decided = "Trash" | "Keep30" | "Later";

// What a stored step says of uncommitted changes: clean, dirty, or nothing
// readable (no facts, no dirty, a dirty that is not a yes or no).
const DIRTY_FACTS = ["clean", "dirty", "none", "noDirty", "notBoolean"] as const;
type DirtyFact = (typeof DIRTY_FACTS)[number];

const eventArb = record({
  // Approving and acting are what the laws judge: drawn more often.
  tag: constantFrom<StepEvent["_tag"]>(
    "approve",
    "approve",
    "approve",
    "start",
    "start",
    "verify",
    "revoke",
    "requeue",
    "retry",
    "succeed",
    "fail",
    "invalidate",
    "hold",
    "withdraw",
  ),
  decision: constantFrom<Decided>("Trash", "Keep30", "Later"),
  discard: boolean(),
  confirm: boolean(),
});

interface Plan {
  readonly kind: "DriverAction" | "DriverChore";
  readonly fromMeasure: boolean;
  readonly destructive: boolean;
  readonly worktree: boolean;
  readonly dirty: DirtyFact;
  readonly events: ReadonlyArray<{
    readonly tag: StepEvent["_tag"];
    readonly decision: Decided;
    readonly discard: boolean;
    readonly confirm: boolean;
  }>;
}

const historyArb: Arbitrary<Plan> = record({
  kind: constantFrom<Plan["kind"]>("DriverAction", "DriverChore"),
  fromMeasure: boolean(),
  destructive: boolean(),
  worktree: boolean(),
  dirty: constantFrom(...DIRTY_FACTS),
  events: array(eventArb, { maxLength: 12 }),
});

const AT = 100 as EpochSeconds;

const BLOCKER = {
  id: "simulators",
  kind: "SimulatorBooted",
  label: "booted",
  resolve: null,
} as const;

// A step of the plan as a run stores it: what traitsOf reads of its spec (its
// kind and action, whether it removes something for good, the facts it was
// planned on). Only a worktree removal says whether it is dirty, but a
// repository's trash keeps the same facts: they lose nothing of a worktree.
const FACTS: Record<DirtyFact, unknown> = {
  clean: { facts: { dirty: false }, bytes: 0 },
  dirty: { facts: { dirty: true }, bytes: 0 },
  none: null,
  noDirty: { facts: {}, bytes: 0 },
  notBoolean: { facts: { dirty: "yes" }, bytes: 0 },
};

const specOf = (plan: Plan): StepSpec =>
  ({
    _tag: plan.kind,
    kind: worktreeOf(plan) ? "RemoveWorktree" : "TrashRepo",
    risk: "Low",
    regenerates: plan.destructive ? "Lost" : "Rebuilt",
    effect: { _tag: "Trash" },
    facts: FACTS[plan.dirty],
  }) as unknown as StepSpec;

// Whether the worktree may have uncommitted changes: when its facts cannot
// be read, it is taken to (fail safe).
const mayBeDirty = (plan: Plan) => plan.dirty !== "clean";

// A worktree removal is always the owner's to decide (a DriverAction).
const worktreeOf = (plan: Plan) => plan.worktree && plan.kind === "DriverAction";

// Each event drawn, with its fields.
const EVENTS: Record<StepEvent["_tag"], (one: Plan["events"][number]) => StepEvent> = {
  approve: (one) => ({
    _tag: "approve",
    approval: {
      at: AT,
      decision: one.decision,
      discardChanges: one.discard,
      confirmDestructive: one.confirm,
    },
  }),
  start: () => ({ _tag: "start", at: AT }),
  succeed: () => ({ _tag: "succeed", at: AT, outcome: { freed: null, note: null } }),
  fail: () => ({ _tag: "fail", at: AT, error: "e" }),
  invalidate: () => ({ _tag: "invalidate", at: AT, reason: "changed" }),
  hold: () => ({ _tag: "hold", reason: "open", blocker: BLOCKER }),
  withdraw: () => ({ _tag: "withdraw", at: AT, reason: "Kept" }),
  revoke: () => ({ _tag: "revoke" }),
  verify: () => ({ _tag: "verify" }),
  requeue: () => ({ _tag: "requeue" }),
  retry: () => ({ _tag: "retry" }),
};

const eventOf = (one: Plan["events"][number]): StepEvent => EVENTS[one.tag](one);

const approvalOf = (state: StepState) => ("approval" in state ? state.approval : null);

// Production, loaded inside the history: a module that cannot load throws
// on every history.
const drive = async (history: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const { initialState, traitsOf, transition } = await import("../../src/domain/machine.ts");
  const traits = traitsOf(specOf(history));
  observe("traits", traits);
  let state = initialState(history.kind, history.fromMeasure);
  observe("start", { state: state._tag });
  for (const one of history.events) {
    const event = eventOf(one);
    const before = state._tag;
    const moved = transition(history.kind, state, event, traits);
    const accepted = Result.isSuccess(moved);
    if (accepted) state = moved.success;
    const failure = Result.isFailure(moved) ? moved.failure : null;
    observe("event", {
      event: one,
      accepted,
      needs: failure?.needs ?? null,
      refusal:
        failure === null
          ? null
          : { from: failure.from, event: failure.event, message: failure.message, before },
      step: state,
      state: state._tag,
      approval: approvalOf(state),
    });
  }
};

const ENDED = new Set(["Done", "Failed", "Invalidated", "Withdrawn"]);
const ACTING = new Set(["Executing", "Done", "Failed"]);

interface Seen {
  readonly event: Plan["events"][number];
  readonly accepted: boolean;
  readonly state: string;
  readonly approval: {
    decision: string;
    discardChanges: boolean;
    confirmDestructive?: boolean;
  } | null;
}

const judge = (plan: Plan, waits: boolean, before: string, seen: Seen): Verdict | undefined => {
  const entersActing = seen.accepted && !ACTING.has(before) && ACTING.has(seen.state);
  const approval = seen.approval;
  return (
    differs(
      "event",
      "M3 an ended step never moves (an invalidated one never runs)",
      ENDED.has(before) && seen.accepted,
      false,
    ) ??
    (entersActing && waits
      ? differs(
          "event",
          "M1 a step that waits acts only on the owner's recorded decision for the Trash",
          approval?.decision ?? null,
          "Trash",
        )
      : undefined) ??
    (entersActing && plan.destructive
      ? differs(
          "event",
          "M2 a Destructive step acts only confirmed",
          approval?.confirmDestructive === true,
          true,
        )
      : undefined) ??
    (seen.accepted && approval?.decision === "Trash" && worktreeOf(plan) && mayBeDirty(plan)
      ? differs(
          "event",
          "M4 a worktree with uncommitted changes, or whose facts cannot say, goes to the Trash only with the owner's agreement to lose them",
          approval.discardChanges,
          true,
        )
      : undefined) ??
    (seen.accepted && approval?.confirmDestructive === true && seen.event.tag === "approve"
      ? differs(
          "event",
          "M2 only a step that removes something for good is confirmed as such",
          plan.destructive,
          true,
        )
      : undefined)
  );
};

// Only a worktree removal loses uncommitted changes, when it was dirty or
// its facts cannot say.
const traitsOf = (plan: Plan): Traits => ({
  kind: plan.kind,
  action: worktreeOf(plan) ? "RemoveWorktree" : "TrashRepo",
  destructive: plan.destructive,
  losesChanges: worktreeOf(plan) && mayBeDirty(plan),
});

interface Refusal {
  readonly from: string;
  readonly event: string;
  readonly message: unknown;
  readonly before: string;
}

// A refusal names the state and the event it refused, and says why.
const refusalSays = (refusal: Refusal | null, tag: string) =>
  refusal === null
    ? undefined
    : differs(
        "event",
        "M0 a refusal names the state and the event it refused, and says why",
        {
          from: refusal.from,
          event: refusal.event,
          says: typeof refusal.message === "string" && refusal.message.length > 0,
        },
        { from: refusal.before, event: tag, says: true },
      );

// Each event against the model of the machine: whether it moves the step,
// where, with what it carries, and what the owner must say more.
const followsTheTable = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
) => {
  const traits = traitsOf(plan);
  let step: ModelStep = initial(traits, plan.fromMeasure);
  for (const { checkpoint, value } of observations) {
    if (checkpoint !== "event") continue;
    const seen = value as Seen & { needs: string | null; step: unknown; refusal: Refusal | null };
    const moved = move(step, eventOf(seen.event) as ModelEvent, traits);
    if (moved.ok) step = moved.step;
    const verdict =
      refusalSays(seen.refusal, seen.event.tag) ??
      differs(
        "event",
        "M0 each event moves a step as the machine's table says, carrying the owner's approval, and says what more a refusal needs",
        { accepted: seen.accepted, needs: seen.needs, step: seen.step },
        { accepted: moved.ok, needs: moved.ok ? null : moved.needs, step },
      );
    if (verdict !== undefined) return verdict;
  }
  return null;
};

// The traits production read from the stored spec.
const traitsRead = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
) => {
  const { kind: _kind, ...traits } = traitsOf(plan);
  return differs(
    "traits",
    "M4 a stored step's traits are its spec's: its action, whether it removes something for good, whether it loses uncommitted changes (taken to, when its facts cannot be read)",
    observations.find((one) => one.checkpoint === "traits")?.value,
    traits,
  );
};

// Where it starts, then each event against the laws M1–M4.
const eachEvent = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict | undefined => {
  const waits = plan.fromMeasure || plan.kind === "DriverAction";
  let before = "";
  for (const { checkpoint, value } of observations) {
    if (checkpoint === "start") {
      const { state } = value as { state: string };
      const verdict = differs(
        "start",
        "M1 a step that waits starts Proposed, a chore Pending",
        state,
        waits ? "Proposed" : "Pending",
      );
      if (verdict !== undefined) return verdict;
      before = state;
    }
    if (checkpoint !== "event") continue;
    const seen = value as Seen;
    const verdict = judge(plan, waits, before, seen);
    if (verdict !== undefined) return verdict;
    before = seen.state;
  }
  return undefined;
};

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const table = followsTheTable(plan, observations) ?? traitsRead(plan, observations);
  if (table !== null && table !== undefined) return table;
  return eachEvent(plan, observations) ?? pass;
};

const trash = (tag: StepEvent["_tag"]) => ({
  tag,
  decision: "Trash" as const,
  discard: false,
  confirm: false,
});

const held: Plan = {
  kind: "DriverAction",
  fromMeasure: false,
  destructive: false,
  worktree: false,
  dirty: "dirty",
  events: ["approve", "verify", "hold", "retry", "verify", "hold", "invalidate"].map((tag) =>
    trash(tag as StepEvent["_tag"]),
  ),
};

// A held step goes back to wait once the owner dealt with it, or leaves the
// run; a repository's dirty facts lose no worktree's changes.
const FIXED: ReadonlyArray<{ readonly name: string; readonly history: Plan }> = [
  { name: "held, retried, held again, invalidated", history: held },
  {
    name: "held, withdrawn",
    history: { ...held, events: held.events.slice(0, 3).concat(trash("withdraw")) },
  },
  {
    name: "a dirty worktree, its changes agreed to lose",
    history: {
      ...held,
      worktree: true,
      events: [{ ...trash("approve"), discard: true }, trash("start")],
    },
  },
  ...(["none", "noDirty", "notBoolean"] as const).map((dirty) => ({
    name: `a worktree whose facts cannot say (${dirty}), trashed without agreeing to lose changes`,
    history: { ...held, worktree: true, dirty, events: [trash("approve"), trash("start")] },
  })),
  {
    name: "a clean worktree, trashed without agreeing to lose changes",
    history: { ...held, worktree: true, dirty: "clean" as const, events: [trash("approve")] },
  },
];

oracleProperty<Plan, null>({
  id: "machine",
  law: {
    statement:
      "For every step, with the traits its stored spec gives, and every sequence of events, it moves as the machine's table says, carrying the owner's approval, and a refusal names the state and event it refused and says why (M0); a step that waits (a consent kind, or any step of a run from a measurement) enters Executing only with an approval deciding it for the Trash (M1), a Destructive one only confirmed, and only such a step is confirmed (M2), an ended step never moves again, so an invalidated one never runs (M3), and a worktree removal (the owner's to decide) whose facts say it had uncommitted changes, or cannot be read, is decided for the Trash only with discardChanges, while no other step's facts lose changes (M4)",
    authority:
      "owner decisions 2026-12-04 (engine laws M; an unreadable dirty fact is taken as uncommitted changes, fail safe; was AGENTS.md: a step that waits for the owner never acts without their recorded decision); AGENTS.md agent rules (--confirm-destructive and --discard-changes only with the owner's agreement); src/domain/machine.ts (one state machine as data) and src/domain/safety.ts (Safe or Destructive derived, never stored)",
    limits:
      "The pure machine (src/domain/machine.ts transition) only, with the traits a stored step's spec gives (traitsOf; destructive by regenerates only, safety.ts is tests/safety.test.ts's): the database's CHECKs are tests/machine-db.test.ts; a run's pause and abort (M5) and the workflows that record a decision are not driven here",
  },
  owns: [
    "src/domain/machine.ts#transition",
    "src/domain/machine.ts#initialState",
    "src/domain/machine.ts#traitsOf",
    "src/domain/machine.ts#transitions",
    "src/domain/machine.ts#stateTags",
    "src/domain/machine.ts#AWAITING_OWNER",
    "src/domain/machine.ts#DirtyFacts",
  ],
  histories: { arbitrary: historyArb, runs: 1500, fixedSeeds: [1, 2], fixed: FIXED },
  model: () => null,
  driver: recording(drive),
  check: (plan, observations) => thrownVerdict(observations) ?? check(plan, observations),
});
