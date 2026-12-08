import { human } from "../words.ts";
import type { Flow } from "./flowModel.ts";
import { type ProgressRun, putOffOf, totalsWords } from "./progressModel.ts";

// What the owner pressed of the run shown.
export type Control = "Pause" | "Resume" | "Stop";

export type RunBar =
  | { readonly _tag: "Select" }
  | { readonly _tag: "Starting" }
  | {
      readonly _tag: "Running";
      readonly freed: number;
      // The groups acting now, by label.
      readonly active: ReadonlyArray<string>;
      readonly words: string;
    }
  | { readonly _tag: "Paused"; readonly freed: number; readonly words: string }
  // The owner pressed Pause, Resume or Stop; the server part has not answered.
  | {
      readonly _tag: "Acting";
      readonly control: Control;
      readonly freed: number;
      readonly words: string;
    }
  | {
      readonly _tag: "Done";
      readonly freed: number;
      readonly words: string;
      readonly putOff: number;
      // What the run put in the Trash and is still there; null when nothing is.
      readonly trash: TrashWords | null;
    }
  | { readonly _tag: "Failed"; readonly message: string };

// The groups acting now, as the server part says.
export const activeGroups = (run: ProgressRun): ReadonlyArray<string> =>
  run.groups.filter((group) => group.state === "Running").map((group) => group.driverLabel);

const going = (run: ProgressRun): RunBar => {
  const words = totalsWords(run.totals);
  if (run.paused) return { _tag: "Paused", freed: run.totals.freed, words };
  return { _tag: "Running", freed: run.totals.freed, active: activeGroups(run), words };
};

const ACTING_WORDS: Record<Control, string> = {
  Pause: "Pausing…",
  Resume: "Resuming…",
  Stop: "Stopping…",
};

export const runBarOf = (flow: Flow, acting: Control | null = null): RunBar => {
  if (flow._tag === "Overview") return { _tag: "Select" };
  if (acting !== null && (flow._tag === "Progress" || flow._tag === "Summary")) {
    const totals = flow.run.totals;
    return { _tag: "Acting", control: acting, freed: totals.freed, words: totalsWords(totals) };
  }
  if (flow._tag === "Starting") return { _tag: "Starting" };
  if (flow._tag === "Failed") return { _tag: "Failed", message: flow.message };
  if (flow._tag === "Progress" || flow.run.paused) return going(flow.run);
  const totals = flow.run.totals;
  return {
    _tag: "Done",
    freed: totals.freed,
    words: totalsWords(totals),
    putOff: putOffOf(flow.run, flow.selected),
    trash: trashWords(flow.run.inTrash),
  };
};

// The bar's line: "Cleaning · freed 1.2 GB · Xcode, Homebrew".
export const runBarText = (bar: RunBar): string => {
  if (bar._tag === "Starting") return "Starting the cleanup…";
  if (bar._tag === "Running") {
    const active = bar.active.length > 0 ? ` · ${bar.active.join(", ")}` : "";
    return `Cleaning · freed ${human(bar.freed)}${active}`;
  }
  if (bar._tag === "Paused") return `Paused · freed ${human(bar.freed)}`;
  if (bar._tag === "Acting") return `${ACTING_WORDS[bar.control]} · freed ${human(bar.freed)}`;
  if (bar._tag === "Done") return `Freed ${human(bar.freed)}`;
  if (bar._tag === "Failed") return "The cleanup stopped";
  return "";
};

// Under it: the counts, or why it stopped.
export const runBarDetail = (bar: RunBar): string | null => {
  if (bar._tag === "Running" || bar._tag === "Acting") return bar.words;
  if (bar._tag === "Paused") return `${bar.words} · resume to go on`;
  if (bar._tag === "Done") {
    const later = bar.putOff > 0 ? ` · ${bar.putOff} left for a later run` : "";
    return `${bar.words}${later}${bar.trash === null ? "" : ` · ${bar.trash.line}`}`;
  }
  return bar._tag === "Failed" ? bar.message : null;
};

// What the end of a run says of what it put in the Trash; null when nothing of it is there.
export interface TrashWords {
  readonly line: string;
  readonly button: string;
  readonly confirm: string;
}

export const trashWords = (inTrash: ProgressRun["inTrash"]): TrashWords | null => {
  if (inTrash.items === 0) return null;
  const things = inTrash.items === 1 ? "1 item" : `${inTrash.items} items`;
  const size = inTrash.bytes === null || inTrash.bytes === 0 ? "" : ` (${human(inTrash.bytes)})`;
  return {
    line: `This cleanup put ${things}${size} in the Trash.`,
    button: `Empty ${things} from the Trash`,
    confirm: `Delete the ${things}${size} this cleanup put in the Trash, and nothing else in it? This cannot be undone.`,
  };
};
