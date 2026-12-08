// Events that do not fit the state change nothing.
import type { ProgressRun } from "./progressModel.ts";

export type Flow =
  | { readonly _tag: "Overview" }
  // The run is being made.
  | { readonly _tag: "Starting" }
  | { readonly _tag: "Progress"; readonly run: ProgressRun; readonly selected: ReadonlySet<string> }
  | { readonly _tag: "Summary"; readonly run: ProgressRun; readonly selected: ReadonlySet<string> }
  | { readonly _tag: "Failed"; readonly message: string };

export type FlowEvent =
  | { readonly _tag: "Clean" }
  | {
      readonly _tag: "Started";
      readonly run: ProgressRun;
      readonly selected: ReadonlyArray<string>;
    }
  | { readonly _tag: "RunUpdated"; readonly run: ProgressRun }
  | { readonly _tag: "Finished"; readonly run: ProgressRun }
  // The run acts again (resumed, an ask answered): the finished run goes on.
  | { readonly _tag: "Resumed" }
  // A run the window did not start acts on these steps now.
  | {
      readonly _tag: "Follow";
      readonly run: ProgressRun;
      readonly selected: ReadonlyArray<string>;
    }
  | { readonly _tag: "Fail"; readonly message: string }
  | { readonly _tag: "Back" };

export const OVERVIEW: Flow = { _tag: "Overview" };

const STARTING: Flow = { _tag: "Starting" };

const following = (event: Extract<FlowEvent, { _tag: "Follow" }>): Flow => ({
  _tag: "Progress",
  run: event.run,
  selected: new Set(event.selected),
});

const fromProgress = (
  state: Extract<Flow, { _tag: "Progress" }>,
  event: FlowEvent,
): Flow | null => {
  if (event._tag === "RunUpdated") return { ...state, run: event.run };
  if (event._tag === "Finished")
    return { _tag: "Summary", run: event.run, selected: state.selected };
  return null;
};

const fromSummary = (state: Extract<Flow, { _tag: "Summary" }>, event: FlowEvent): Flow | null => {
  // The run read again after it ended (its items emptied from the Trash).
  if (event._tag === "RunUpdated") return { ...state, run: event.run };
  if (event._tag === "Resumed")
    return { _tag: "Progress", run: state.run, selected: state.selected };
  if (event._tag === "Follow") return following(event);
  return null;
};

// Back leaves every state that waits on nobody; a run going keeps going on
// the server part either way, and Progress waits for it.
const backAllowed = (flow: Flow) => flow._tag !== "Starting" && flow._tag !== "Progress";

const next = (flow: Flow, event: FlowEvent): Flow | null => {
  if (flow._tag === "Overview" || flow._tag === "Failed") {
    if (event._tag === "Clean") return STARTING;
    return event._tag === "Follow" ? following(event) : null;
  }
  if (flow._tag === "Starting" && event._tag === "Started") {
    return { _tag: "Progress", run: event.run, selected: new Set(event.selected) };
  }
  if (flow._tag === "Progress") return fromProgress(flow, event);
  if (flow._tag === "Summary") return fromSummary(flow, event);
  return null;
};

export const step = (flow: Flow, event: FlowEvent): Flow => {
  if (event._tag === "Back") return backAllowed(flow) ? OVERVIEW : flow;
  if (event._tag === "Fail")
    return flow._tag === "Overview" ? flow : { _tag: "Failed", message: event.message };
  return next(flow, event) ?? flow;
};

// The run the flow shows, while it shows one.
export const runOf = (flow: Flow) =>
  flow._tag === "Progress" || flow._tag === "Summary" ? flow : null;
