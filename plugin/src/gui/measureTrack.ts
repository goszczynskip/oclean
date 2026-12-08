// A measurement that ends keeps the screen measuring until its view has been read, then swaps in one
// step: the panel never falls back to "not measured yet" in between. The stored view and the job
// are each a Load (load.ts): every request numbered, an answer older than one already taken
// dropped, a known value kept through a failed read. A click shows measuring at once and the
// start's answer settles it (a poll answered while the start is out says what was before it).
// Laws: tests/oracles/loads.oracle.test.ts (LS1–LS5, MS1–MS3)
import type { MeasureJobState, MeasureView } from "../rpc.ts";
import { answer, ask, fail, type Load, type Loads, knownOf, UNASKED } from "./load.ts";

export interface Tracked {
  readonly view: Loads<MeasureView | null>;
  readonly job: Loads<MeasureJobState>;
  // The owner asked to measure; the start has not answered.
  readonly starting: boolean;
  // The job ended; a view asked from this request on settles it (0: not settling).
  readonly settleFrom: number;
}

export type TrackEvent =
  | { readonly _tag: "ViewAsked" }
  | { readonly _tag: "ViewRead"; readonly seq: number; readonly view: MeasureView | null }
  | { readonly _tag: "ViewFailed"; readonly seq: number; readonly message: string }
  // A poll of the job, or the owner's start.
  | { readonly _tag: "JobAsked"; readonly start: boolean }
  | {
      readonly _tag: "JobRead";
      readonly seq: number;
      readonly start: boolean;
      readonly job: MeasureJobState;
    }
  | {
      readonly _tag: "JobFailed";
      readonly seq: number;
      readonly start: boolean;
      readonly message: string;
    };

export interface Step {
  readonly state: Tracked;
  // The number the event's request was given (for an Asked event).
  readonly seq: number;
  // The stored view must be read again.
  readonly reload: boolean;
}

export const UNKNOWN: Tracked = { view: UNASKED, job: UNASKED, starting: false, settleFrom: 0 };

const IDLE: MeasureJobState = { _tag: "Idle" };

const jobOf = (load: Load<MeasureJobState>) => knownOf(load) ?? IDLE;

// The job's answer, and whether it says a job ended.
const jobRead = (state: Tracked, event: Extract<TrackEvent, { _tag: "JobRead" }>): Step => {
  // While the start is out, a poll says what was before it.
  if (state.starting && !event.start) return { state, seq: event.seq, reload: false };
  const before = jobOf(state.job.load);
  const answered = answer(state.job, event.seq, event.job);
  // The start answers after the server part took the job: a poll that went
  // out while it was out may have been answered before that, so none is
  // taken after it.
  const job =
    event.start && answered.load._tag === "Known" && answered !== state.job
      ? { ...answered, applied: answered.asked, load: { ...answered.load, refreshing: false } }
      : answered;
  const after = jobOf(job.load);
  const ended = job !== state.job && before._tag === "Running" && after._tag !== "Running";
  const settleFrom = ended ? state.view.asked + 1 : state.settleFrom;
  const starting = event.start ? false : state.starting;
  return { state: { ...state, job, starting, settleFrom }, seq: event.seq, reload: ended };
};

// A view answered from the settling request on ends the settling.
const settled = (state: Tracked, seq: number) =>
  state.settleFrom !== 0 && seq >= state.settleFrom ? 0 : state.settleFrom;

const viewEvent = (state: Tracked, event: TrackEvent & { readonly seq: number }): Step => {
  const view =
    event._tag === "ViewRead"
      ? answer(state.view, event.seq, event.view)
      : event._tag === "ViewFailed"
        ? fail(state.view, event.seq, event.message)
        : state.view;
  return {
    state: { ...state, view, settleFrom: settled(state, event.seq) },
    seq: event.seq,
    reload: false,
  };
};

const jobFailed = (state: Tracked, event: Extract<TrackEvent, { _tag: "JobFailed" }>): Step => {
  if (state.starting && !event.start) return { state, seq: event.seq, reload: false };
  const job = fail(state.job, event.seq, event.message);
  const starting = event.start ? false : state.starting;
  return { state: { ...state, job, starting }, seq: event.seq, reload: false };
};

export const track = (state: Tracked, event: TrackEvent): Step => {
  if (event._tag === "ViewAsked") {
    const asked = ask(state.view);
    return { state: { ...state, view: asked.state }, seq: asked.seq, reload: false };
  }
  if (event._tag === "JobAsked") {
    const asked = ask(state.job);
    const starting = state.starting || event.start;
    return { state: { ...state, job: asked.state, starting }, seq: asked.seq, reload: false };
  }
  if (event._tag === "JobRead") return jobRead(state, event);
  if (event._tag === "JobFailed") return jobFailed(state, event);
  return viewEvent(state, event);
};

// The job as known; idle before any answer.
export const jobNow = (state: Tracked): MeasureJobState => jobOf(state.job.load);

export const measuring = (state: Tracked) =>
  state.starting || jobNow(state)._tag === "Running" || state.settleFrom !== 0;

export type Screen = "Pending" | "Failed" | "FirstRun" | "Measured";

// What the panel's body shows: placeholders until the first answer (or
// while every read failed: with why), the first-run card while nothing was
// measured (measuring or not), else the measurement. Every screen keeps one
// layout: rows, header and bar stay where they are.
export const screenOf = (state: Tracked): Screen => {
  const load = state.view.load;
  if (load._tag === "Failed") return "Failed";
  if (load._tag !== "Known") return "Pending";
  return load.value === null ? "FirstRun" : "Measured";
};
