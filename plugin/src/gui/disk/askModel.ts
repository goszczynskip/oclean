// Nothing is answered for the owner.
import type { RunView } from "../../rpc.ts";
import type { Ask, AskOption } from "../../rpc.ts";

const items = (count: number) => (count === 1 ? "1 item" : `${count} items`);

// "Xcode · 7 items": whose ask it is and what it is about.
export const askMeta = (ask: Ask): string => {
  const parts = [
    ask.driverLabel ?? ask.driver,
    ask.steps.length > 0 ? items(ask.steps.length) : null,
  ];
  return parts.filter((part): part is string => part !== null).join(" · ");
};

export type AskAction =
  // The window answers it (a preflight's Skip, Confirm or Cancel).
  | { readonly _tag: "Local"; readonly ask: Ask; readonly option: AskOption }
  // A preflight's Try again: the window runs the preflight again (nothing
  // to answer before a run; still there, the ask says so).
  | { readonly _tag: "Recheck"; readonly ask: Ask }
  // The server part answers it: answerAsk.
  | {
      readonly _tag: "Answer";
      readonly run: string | null;
      readonly ask: string;
      readonly option: string;
    };

const answeredHere = (option: AskOption) =>
  option.effect === "Skip" || option.effect === "Confirm" || option.effect === "Cancel";

export const actionOf = (ask: Ask, option: AskOption): AskAction => {
  if (ask.run === null && answeredHere(option)) return { _tag: "Local", ask, option };
  if (ask.run === null && option.effect === "Retry") return { _tag: "Recheck", ask };
  return { _tag: "Answer", run: ask.run, ask: ask.id, option: option.id };
};

export type AskRun = RunView;

// The run's asks: the server part's listed ones, else the run view's.
export const runAsksOf = (
  run: AskRun | null,
  listed: ReadonlyArray<Ask> | null,
): ReadonlyArray<Ask> => (run === null ? [] : (listed ?? run.asks));

// The steps a run the window did not start acts on, to follow: all but those
// waiting for a decision or left out of it.
export const followedOf = (run: Pick<RunView, "steps">): ReadonlyArray<string> =>
  run.steps
    .filter((step) => step.state !== "Proposed" && step.state !== "Withdrawn")
    .map((step) => step.ref);

// What answering said, a line each (each app's outcome): one that went as asked is not a failure.
export const outcomeLines = (message: string) =>
  message
    .split("\n")
    .filter((text) => text.trim() !== "")
    .map((text) => ({ text, ok: /: closed(;|$)/.test(text) }));
