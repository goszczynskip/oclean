// The step state machine as data: the code that moves steps, the database constraints and the tests
// all read these tables.
// Laws: tests/oracles/machine.oracle.test.ts (M0–M4: traits read from a stored spec)
import { Data, Match, Option, Result, Schema } from "effect";
import { DESTRUCTIVE, isDestructiveSpec } from "./safety.ts";
import type { Blocker } from "./blocker.ts";
import type { EpochSeconds } from "./primitives.ts";
import {
  actionOf,
  type Approval,
  plannedWithConsent,
  type StateTag,
  type StepKind,
  type StepOutcome,
  type StepSpec,
  type StepState,
  type WithdrawReason,
} from "./step.ts";

export type StepEvent =
  | { readonly _tag: "approve"; readonly approval: Approval }
  // The owner takes back a consent the step has not acted on yet.
  | { readonly _tag: "revoke" }
  // Its driver checks it right before it acts.
  | { readonly _tag: "verify" }
  // A step being verified when its process stopped goes back to wait.
  | { readonly _tag: "requeue" }
  // A held step goes back to wait for its turn once the owner dealt with
  // what was in its way (or asked to try again).
  | { readonly _tag: "retry" }
  | { readonly _tag: "start"; readonly at: EpochSeconds }
  | { readonly _tag: "succeed"; readonly at: EpochSeconds; readonly outcome: StepOutcome }
  | { readonly _tag: "fail"; readonly at: EpochSeconds; readonly error: string }
  | { readonly _tag: "invalidate"; readonly at: EpochSeconds; readonly reason: string }
  // Something the owner can deal with is in its way: it waits for them.
  | { readonly _tag: "hold"; readonly reason: string; readonly blocker: Blocker }
  | { readonly _tag: "withdraw"; readonly at: EpochSeconds; readonly reason: WithdrawReason };
export type EventTag = StepEvent["_tag"];

export const transitions = {
  Pending: { verify: "Verifying", start: "Executing", invalidate: "Invalidated" },
  Proposed: { approve: "Approved", invalidate: "Invalidated", withdraw: "Withdrawn" },
  Approved: {
    verify: "Verifying",
    start: "Executing",
    revoke: "Proposed",
    invalidate: "Invalidated",
    withdraw: "Withdrawn",
  },
  Verifying: { start: "Executing", invalidate: "Invalidated", hold: "Held", requeue: "Approved" },
  Held: { retry: "Approved", invalidate: "Invalidated", withdraw: "Withdrawn" },
  Executing: { succeed: "Done", fail: "Failed" },
  Done: {},
  Failed: {},
  Invalidated: {},
  Withdrawn: {},
} as const satisfies { readonly [S in StateTag]: Partial<Record<EventTag, StateTag>> };

export const stateTags = Object.keys(transitions) as ReadonlyArray<StateTag>;

const statesWhere = (holds: (state: StateTag) => boolean): ReadonlyArray<StateTag> =>
  stateTags.filter((state) => holds(state));

const moves = (state: StateTag) => Object.keys(transitions[state]).length > 0;

// The states a step ends in: nothing moves it any more.
export const ENDED = statesWhere((state) => !moves(state));

// The states in which a step waits for the owner: those their decision can
// still take it out of the run from (kept, aborted, put off).
export const AWAITING_OWNER = statesWhere((state) => "withdraw" in transitions[state]);

// The states a step is under way in: neither ended nor waiting for the
// owner. Under the lock only a running process leaves a step in them.
export const UNDER_WAY = statesWhere((state) => moves(state) && !AWAITING_OWNER.includes(state));

// How a column is filled in a state. `ifConsent`: present whenever the step's
// kind needs consent (a step that trashes never acts unapproved), optional
// for the other kinds, which a run started from a measurement (`apply
// --from-measure`) also approves. `oneOf`: present, with one of these values.
export type Presence =
  | "absent"
  | "present"
  | "ifConsent"
  | "optional"
  | { readonly oneOf: ReadonlyArray<string> };

// Which kinds a state allows (step.ts `stepKinds`). Only automatic kinds are
// Pending; any kind may wait for the owner, since a run started from a
// measurement proposes its automatic steps too.
export interface Shape {
  readonly kinds: "automatic" | "any";
  readonly approvedAt: Presence;
  readonly startedAt: Presence;
  readonly finishedAt: Presence;
  // Why it failed, was invalidated or withdrawn; a Done step's note.
  readonly detail: Presence;
  // What a Done step freed, and how it knows (measured or its tool said):
  // both or neither (store/checks.ts).
  readonly freedBytes: Presence;
  // What held an Invalidated step back that the owner can deal with.
  readonly blocker: Presence;
}

const withdrawReasons: ReadonlyArray<WithdrawReason> = ["Kept", "Aborted", "Postponed"];

const shape = (
  kinds: Shape["kinds"],
  columns: Pick<Shape, "approvedAt" | "startedAt" | "finishedAt" | "detail">,
  extra: Partial<Pick<Shape, "freedBytes" | "blocker">> = {},
): Shape => ({ kinds, ...columns, freedBytes: "absent", blocker: "absent", ...extra });

const unstarted = { startedAt: "absent", finishedAt: "absent", detail: "absent" } as const;

export const shapes = {
  Pending: shape("automatic", { approvedAt: "absent", ...unstarted }),
  Proposed: shape("any", { approvedAt: "absent", ...unstarted }),
  Approved: shape("any", { approvedAt: "present", ...unstarted }),
  Verifying: shape("any", { approvedAt: "ifConsent", ...unstarted }),
  Executing: shape("any", {
    approvedAt: "ifConsent",
    startedAt: "present",
    finishedAt: "absent",
    detail: "absent",
  }),
  Done: shape(
    "any",
    { approvedAt: "ifConsent", startedAt: "present", finishedAt: "present", detail: "optional" },
    { freedBytes: "optional" },
  ),
  Failed: shape("any", {
    approvedAt: "ifConsent",
    startedAt: "present",
    finishedAt: "present",
    detail: "present",
  }),
  Held: shape(
    "any",
    { approvedAt: "present", ...unstarted, detail: "present" },
    { blocker: "present" },
  ),
  Invalidated: shape("any", {
    approvedAt: "optional",
    startedAt: "absent",
    finishedAt: "present",
    detail: "present",
  }),
  Withdrawn: shape("any", {
    approvedAt: "optional",
    startedAt: "absent",
    finishedAt: "present",
    detail: { oneOf: withdrawReasons },
  }),
} as const satisfies { readonly [S in StateTag]: Shape };

// The events by which a step goes to act. Only a step decided for the Trash
// takes them from Approved (`transition` refuses the others).
const acting: ReadonlySet<EventTag> = new Set<EventTag>(["verify", "start"]);

// The states a step decided otherwise than for the Trash (kept, put off) can
// be in: Approved, and whatever Approved leads to without acting and without
// dropping its approval (a state whose shape has none). A newer run that
// supersedes it invalidates it, decision and all: the decision was given and
// never carried out. The database's step_decision CHECK is written from these.
const otherwiseDecided = (): ReadonlyArray<StateTag> => {
  const reached = new Set<StateTag>(["Approved"]);
  const queue: Array<StateTag> = ["Approved"];
  for (let state = queue.shift(); state !== undefined; state = queue.shift()) {
    const row: Partial<Record<EventTag, StateTag>> = transitions[state];
    const next = Object.entries(row).flatMap(([event, to]) =>
      acting.has(event as EventTag) || shapes[to].approvedAt === "absent" || reached.has(to)
        ? []
        : [to],
    );
    for (const to of next) reached.add(to);
    queue.push(...next);
  }
  return [...reached];
};
export const decidedOtherwiseStates = otherwiseDecided();

// What the owner must also say for a step to be decided for the Trash: that
// it may lose uncommitted changes, that it removes something for good.
export type ConsentNeeded = "discardChanges" | "confirmDestructive";

export class IllegalTransition extends Data.TaggedError("IllegalTransition")<{
  readonly from: StateTag;
  readonly event: EventTag;
  readonly message: string;
  readonly needs?: ConsentNeeded;
}> {}

// A step waits for the owner when its kind needs consent, or when its run was
// started from a measurement (the owner's selection decides everything);
// otherwise it runs at once.
export const initialState = (kind: StepKind, fromMeasure: boolean): StepState =>
  fromMeasure || plannedWithConsent(kind) ? { _tag: "Proposed" } : { _tag: "Pending" };

export const targetOf = (from: StateTag, event: EventTag): StateTag | undefined => {
  const row: Partial<Record<EventTag, StateTag>> = transitions[from];
  return row[event];
};

const approvalOf = (state: StepState): Approval | null =>
  "approval" in state ? state.approval : null;

// The approval a step goes back to wait with (requeue, retry); `transition`
// refuses those moves for a step that has none.
const waitingWith = (from: StepState): StepState => {
  const approval = approvalOf(from);
  return approval === null ? from : { _tag: "Approved", approval };
};

const startedAtOf = (state: StepState): EpochSeconds =>
  state._tag === "Executing" ? state.startedAt : (0 as EpochSeconds);

// The state `event` leads to from `from`. Only called for a pair the table allows.
const enter = (from: StepState, event: StepEvent): StepState => {
  const approval = approvalOf(from);
  return Match.valueTags(event, {
    approve: ({ approval: given }): StepState => ({ _tag: "Approved", approval: given }),
    revoke: (): StepState => ({ _tag: "Proposed" }),
    verify: (): StepState => ({ _tag: "Verifying", approval }),
    requeue: (): StepState => waitingWith(from),
    retry: (): StepState => waitingWith(from),
    start: ({ at }): StepState => ({ _tag: "Executing", approval, startedAt: at }),
    succeed: ({ at, outcome }): StepState => ({
      _tag: "Done",
      approval,
      startedAt: startedAtOf(from),
      finishedAt: at,
      outcome,
    }),
    fail: ({ at, error }): StepState => ({
      _tag: "Failed",
      approval,
      startedAt: startedAtOf(from),
      finishedAt: at,
      error,
    }),
    invalidate: ({ at, reason }): StepState => ({
      _tag: "Invalidated",
      approval,
      finishedAt: at,
      reason,
    }),
    hold: ({ reason, blocker }): StepState =>
      approval === null ? from : { _tag: "Held", approval, reason, blocker },
    withdraw: ({ at, reason }): StepState => ({
      _tag: "Withdrawn",
      approval,
      finishedAt: at,
      reason,
    }),
  });
};

const refuse = (from: StateTag, event: EventTag, message: string, needs?: ConsentNeeded) =>
  Result.fail(new IllegalTransition({ from, event, message, ...(needs && { needs }) }));

// What may lose uncommitted changes when the owner says so: a worktree
// removal, the repos driver's action. The database's step_discard CHECK is
// written from these.
export const discarding = {
  kinds: ["DriverAction"],
  action: "RemoveWorktree",
} as const satisfies {
  readonly kinds: ReadonlyArray<StepKind>;
  readonly action: string;
};

// Whether a step of `kind` doing `action` may discard changes.
export const canDiscard = (kind: StepKind, action: string | null) =>
  (discarding.kinds as ReadonlyArray<StepKind>).includes(kind) && action === discarding.action;

const discardsChanges = (kind: StepKind, action: string | null, approval: Approval) =>
  canDiscard(kind, action) && approval.decision === "Trash";

// What may lose something for good: a driver's step whose action its driver
// says is Destructive (domain/safety.ts). The database's step_confirm CHECK
// is written from these, reading the risk, regenerates, effect and facts of
// the spec.
export const confirming = {
  kinds: ["DriverAction", "DriverChore"],
  ...DESTRUCTIVE,
} as const satisfies {
  readonly kinds: ReadonlyArray<StepKind>;
  readonly risks: ReadonlyArray<string>;
  readonly regenerates: ReadonlyArray<string>;
  readonly runsNothing: ReadonlyArray<string>;
  readonly kept: { readonly path: string; readonly state: string };
};

interface Refusal {
  readonly message: string;
  readonly needs?: ConsentNeeded;
}

// Only a step decided for the Trash needs the owner to say more: that its
// worktree's uncommitted changes may go, that it removes something for good.
// Kept or put off, it loses nothing.
const trashRefusal = (approval: Approval, traits: DriverStepTraits): Refusal | null => {
  if (approval.decision !== "Trash") return null;
  if (traits.losesChanges && !approval.discardChanges) {
    return { message: "it loses uncommitted changes: agree to lose them", needs: "discardChanges" };
  }
  if (traits.destructive && approval.confirmDestructive !== true) {
    return { message: "it removes something for good: confirm it", needs: "confirmDestructive" };
  }
  return null;
};

// A Destructive step runs only when the owner confirmed it, and only such a
// step is confirmed.
const consentRefusal = (
  from: StepState,
  event: StepEvent,
  traits: DriverStepTraits,
): Refusal | null => {
  if (event._tag === "approve" && event.approval.confirmDestructive && !traits.destructive) {
    return { message: "only a step that removes something for good is confirmed as such" };
  }
  if (event._tag === "approve") return trashRefusal(event.approval, traits);
  if (event._tag !== "start" || !traits.destructive) return null;
  return approvalOf(from)?.confirmDestructive === true
    ? null
    : { message: "it removes something for good and was not confirmed" };
};

// What a driver's step is besides its kind: its action (the driver's kind)
// and whether it removes something for good.
export interface DriverStepTraits {
  readonly action: string | null;
  readonly destructive: boolean;
  // The worktree it removes had uncommitted changes when planned, or its
  // facts cannot say whether it had (fail safe).
  readonly losesChanges: boolean;
}

// What a driver's worktree removal says of the worktree (the repos driver's
// WorktreeFacts): only whether it had uncommitted changes matters here.
const DirtyFacts = Schema.Struct({ facts: Schema.Struct({ dirty: Schema.Boolean }) });

// A worktree removal whose facts cannot be read is taken to lose changes:
// the owner agrees to lose them before it goes, as for a dirty one.
const losesChanges = (spec: StepSpec) => {
  if (!canDiscard(spec._tag, spec.kind)) return false;
  const facts = Schema.decodeUnknownOption(DirtyFacts)(spec.facts);
  return Option.match(facts, { onNone: () => true, onSome: (read) => read.facts.dirty });
};

// A stored step's traits, read from its spec.
export const traitsOf = (spec: StepSpec): DriverStepTraits => ({
  action: actionOf(spec),
  destructive: isDestructiveSpec(spec),
  losesChanges: losesChanges(spec),
});

// Only a step decided for the Trash waits for the owner: one held by what
// is in its way (an app open, a simulator booted), one being verified when
// its process stopped, one held back once the owner dealt with it.
const backRefusal = (from: StepState, event: StepEvent): string | null => {
  if (event._tag !== "requeue" && event._tag !== "retry" && event._tag !== "hold") return null;
  if (approvalOf(from)?.decision !== "Trash") {
    return "only a step decided for the Trash waits for the owner";
  }
  return null;
};

// Moves a step of `kind` from `from` by `event`, or says why it cannot. A
// driver's step names its traits (traitsOf).
export const transition = (
  kind: StepKind,
  from: StepState,
  event: StepEvent,
  traits: DriverStepTraits,
): Result.Result<StepState, IllegalTransition> => {
  if (targetOf(from._tag, event._tag) === undefined) {
    return refuse(from._tag, event._tag, `a ${from._tag} step cannot ${event._tag}`);
  }
  const refused = consentRefusal(from, event, traits);
  if (refused !== null) return refuse(from._tag, event._tag, refused.message, refused.needs);
  if (
    event._tag === "approve" &&
    event.approval.discardChanges &&
    !discardsChanges(kind, traits.action, event.approval)
  ) {
    return refuse(
      from._tag,
      event._tag,
      "only a worktree removal to the Trash can discard changes",
    );
  }
  // Only a step decided for the Trash acts; the others leave the run.
  if (acting.has(event._tag) && from._tag === "Approved" && from.approval.decision !== "Trash") {
    return refuse(from._tag, event._tag, `a step decided ${from.approval.decision} does not run`);
  }
  const back = backRefusal(from, event);
  if (back !== null) return refuse(from._tag, event._tag, back);
  return Result.succeed(enter(from, event));
};
