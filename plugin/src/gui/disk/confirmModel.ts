// Ticking another Destructive item after confirming asks again.
import type { Decision } from "../../rpc.ts";
import { human } from "../words.ts";
import { chosenOf, choicesOf, exclusive } from "./modesModel.ts";
import type { PreviewItem } from "./previewModel.ts";

const isDestructive = (item: PreviewItem) => item.safety === "Destructive";

// The ticked items, each in its chosen mode.
const chosenItems = (items: ReadonlyArray<PreviewItem>, selected: ReadonlySet<string>) =>
  choicesOf(items).flatMap((choice) => {
    const chosen = chosenOf(choice, selected);
    return chosen === null ? [] : [chosen];
  });

export interface ConfirmSection {
  readonly items: ReadonlyArray<PreviewItem>;
  readonly bytes: number;
  readonly size: string;
  // The owner confirmed every one of them.
  readonly confirmed: boolean;
}

export const confirmSectionOf = (
  items: ReadonlyArray<PreviewItem>,
  selected: ReadonlySet<string>,
  confirmed: ReadonlySet<string>,
): ConfirmSection => {
  const destructive = chosenItems(items, selected).filter((item) => isDestructive(item));
  const bytes = destructive.reduce((sum, item) => sum + item.frees, 0);
  return {
    items: destructive,
    bytes,
    size: human(bytes),
    confirmed: destructive.length > 0 && destructive.every((item) => confirmed.has(item.ref)),
  };
};

// What "I confirm" confirms: the Destructive items ticked now.
export const confirming = (items: ReadonlyArray<PreviewItem>, selected: ReadonlySet<string>) =>
  new Set(
    chosenItems(items, selected)
      .filter((item) => isDestructive(item))
      .map((item) => item.ref),
  );

// What Clean runs: the Safe ticked items, and the Destructive ones the owner
// confirmed.
export const runnable = (
  items: ReadonlyArray<PreviewItem>,
  selected: ReadonlySet<string>,
  confirmed: ReadonlySet<string>,
): ReadonlySet<string> =>
  new Set(
    chosenItems(items, selected)
      .filter((item) => !isDestructive(item) || confirmed.has(item.ref))
      .map((item) => item.ref),
  );

// Of what runs, what the owner confirmed removes something for good.
export const confirmedOf = (
  items: ReadonlyArray<PreviewItem>,
  run: ReadonlySet<string>,
): ReadonlyArray<string> =>
  items.filter((item) => run.has(item.ref) && isDestructive(item)).map((item) => item.ref);

// What the owner ticked and confirmed on the preview.
export interface Ticked {
  readonly items: ReadonlyArray<PreviewItem>;
  readonly selected: ReadonlySet<string>;
  readonly confirmed: ReadonlySet<string>;
}

// What Clean runs: the Safe ticked items, and the Destructive ones confirmed;
// and of those, the ones confirmed.
export const cleanSelection = (state: Ticked) => {
  const run = runnable(state.items, exclusive(state.items, state.selected), state.confirmed);
  return { run, confirmed: confirmedOf(state.items, run) };
};

// A waiting run's selection: the ticked steps go (a Destructive one only
// confirmed), the others, unticked or Destructive and unconfirmed, leave the
// run for a later one when undecided, and earlier keeps stay as decided.
export const runDecisions = (state: Ticked) => {
  const { run: selected } = cleanSelection(state);
  return state.items.flatMap((item): ReadonlyArray<{ step: string; decision: Decision }> => {
    if (selected.has(item.ref)) return [{ step: item.ref, decision: "Trash" }];
    return item.decision === null || item.decision === "Trash"
      ? [{ step: item.ref, decision: "Later" }]
      : [];
  });
};
