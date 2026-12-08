// The machine oracle's model of a step's moves, written from the states and
// rules the owner's decisions describe, not from
// src/domain/machine.ts: which event moves which state where, what each state
// carries (the owner's approval, when it started and ended, why), and what is
// refused, with what the owner must say more.

export type Tag =
  | "Pending"
  | "Proposed"
  | "Approved"
  | "Verifying"
  | "Executing"
  | "Done"
  | "Failed"
  | "Held"
  | "Invalidated"
  | "Withdrawn";

export interface Approval {
  readonly at: number;
  readonly decision: "Trash" | "Keep30" | "Later";
  readonly discardChanges: boolean;
  readonly confirmDestructive: boolean;
}

export interface ModelStep {
  readonly _tag: Tag;
  readonly approval?: Approval | null;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly error?: string;
  readonly reason?: string;
  readonly blocker?: unknown;
  readonly outcome?: unknown;
}

export interface Event {
  readonly _tag: string;
  readonly approval?: Approval;
  readonly at?: number;
  readonly error?: string;
  readonly reason?: string;
  readonly blocker?: unknown;
  readonly outcome?: unknown;
}

export interface Traits {
  readonly kind: "DriverAction" | "DriverChore";
  readonly action: string;
  readonly destructive: boolean;
  readonly losesChanges: boolean;
}

export type Moved =
  | { readonly ok: true; readonly step: ModelStep }
  | { readonly ok: false; readonly needs: "discardChanges" | "confirmDestructive" | null };

const MOVES: Readonly<Record<Tag, Readonly<Record<string, Tag>>>> = {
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
};

const refused = (needs: "discardChanges" | "confirmDestructive" | null = null): Moved => ({
  ok: false,
  needs,
});

const approvalOf = (step: ModelStep) => step.approval ?? null;

// What an approval given lacks, or claims that the step does not need.
const approvalRefusal = (given: Approval, traits: Traits): Moved | null => {
  const trash = given.decision === "Trash";
  if (given.confirmDestructive && !traits.destructive) return refused();
  if (trash && traits.losesChanges && !given.discardChanges) return refused("discardChanges");
  if (trash && traits.destructive && !given.confirmDestructive)
    return refused("confirmDestructive");
  const discards = traits.kind === "DriverAction" && traits.action === "RemoveWorktree" && trash;
  return given.discardChanges && !discards ? refused() : null;
};

const ACTING = new Set(["verify", "start"]);
const BACK = new Set(["requeue", "retry", "hold"]);

// Why the owner's say is not enough; null when it is.
const consentRefusal = (step: ModelStep, event: Event, traits: Traits): Moved | null => {
  if (event._tag === "approve" && event.approval !== undefined)
    return approvalRefusal(event.approval, traits);
  const decided = approvalOf(step);
  if (event._tag === "start" && traits.destructive && decided?.confirmDestructive !== true)
    return refused();
  if (ACTING.has(event._tag) && step._tag === "Approved" && decided?.decision !== "Trash")
    return refused();
  return BACK.has(event._tag) && decided?.decision !== "Trash" ? refused() : null;
};

const entered = (step: ModelStep, event: Event, to: Tag): ModelStep => {
  const approval = approvalOf(step);
  switch (event._tag) {
    case "approve":
      return { _tag: "Approved", approval: event.approval ?? null };
    case "revoke":
      return { _tag: "Proposed" };
    case "requeue":
    case "retry":
      return { _tag: "Approved", approval };
    case "start":
      return { _tag: "Executing", approval, startedAt: event.at ?? 0 };
    case "succeed":
      return {
        _tag: "Done",
        approval,
        startedAt: step.startedAt ?? 0,
        finishedAt: event.at ?? 0,
        outcome: event.outcome,
      };
    case "fail":
      return {
        _tag: "Failed",
        approval,
        startedAt: step.startedAt ?? 0,
        finishedAt: event.at ?? 0,
        error: event.error ?? "",
      };
    case "invalidate":
      return {
        _tag: "Invalidated",
        approval,
        finishedAt: event.at ?? 0,
        reason: event.reason ?? "",
      };
    case "hold":
      return { _tag: "Held", approval, reason: event.reason ?? "", blocker: event.blocker };
    case "withdraw":
      return { _tag: "Withdrawn", approval, finishedAt: event.at ?? 0, reason: event.reason ?? "" };
    default:
      return { _tag: to, approval };
  }
};

export const move = (step: ModelStep, event: Event, traits: Traits): Moved => {
  const to = MOVES[step._tag][event._tag];
  if (to === undefined) return refused();
  return consentRefusal(step, event, traits) ?? { ok: true, step: entered(step, event, to) };
};

// A step waits for the owner when its kind needs consent or its run was
// started from a measurement; a chore runs at once.
export const initial = (traits: Traits, fromMeasure: boolean): ModelStep =>
  fromMeasure || traits.kind === "DriverAction" ? { _tag: "Proposed" } : { _tag: "Pending" };
