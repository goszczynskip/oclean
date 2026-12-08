// Laws: tests/oracles/stops.oracle.test.ts (L6), tests/oracles/selection.oracle.test.ts (L8)
import type { Mode } from "./engineFields.ts";

export interface Moded {
  readonly ref: string;
  readonly action: string;
  readonly mode: Mode;
  readonly alternativeOf: string | null;
  readonly preselect: boolean;
  readonly frees: number;
}

// The rows: each item's Default (or an action alone) as `main`, with the
// Deeper action that replaces it, if offered.
export interface Choice<T extends Moded> {
  readonly main: T;
  readonly deeper: T | null;
}

const isDeeper = (item: Moded) => item.mode === "Deeper";

// A Deeper action whose Default is not in the list stands alone: it is its
// own row, and still never a light pick.
export const choicesOf = <T extends Moded>(items: ReadonlyArray<T>): ReadonlyArray<Choice<T>> => {
  const byAction = new Map(items.map((item) => [item.action, item] as const));
  const paired = new Map<string, T>();
  for (const item of items) {
    const base = item.alternativeOf === null ? undefined : byAction.get(item.alternativeOf);
    if (isDeeper(item) && base !== undefined && !isDeeper(base) && !paired.has(base.ref)) {
      paired.set(base.ref, item);
    }
  }
  const partners = new Set([...paired.values()].map((item) => item.ref));
  return items
    .filter((item) => !partners.has(item.ref))
    .map((main) => ({ main, deeper: paired.get(main.ref) ?? null }));
};

// Each ref's other mode, both ways.
const partnersOf = (choices: ReadonlyArray<Choice<Moded>>) => {
  const partners = new Map<string, string>();
  for (const { main, deeper } of choices) {
    if (deeper === null) continue;
    partners.set(main.ref, deeper.ref);
    partners.set(deeper.ref, main.ref);
  }
  return partners;
};

// Whether an item is ticked before the owner looks: never a Deeper action,
// else what the driver said.
export const preselected = (item: Moded) => !isDeeper(item) && item.preselect;

// The mode a row shows: Deeper while its Deeper action is ticked.
export const modeOf = (choice: Choice<Moded>, selected: ReadonlySet<string>): Mode =>
  choice.deeper !== null && selected.has(choice.deeper.ref) ? "Deeper" : "Default";

// The ticked action of a row, if any.
export const chosenOf = <T extends Moded>(choice: Choice<T>, selected: ReadonlySet<string>) => {
  if (choice.deeper !== null && selected.has(choice.deeper.ref)) return choice.deeper;
  return selected.has(choice.main.ref) ? choice.main : null;
};

// The selection with at most one mode per row: where both are ticked, the
// Deeper one (the owner's later, deliberate choice) stays.
export const exclusive = (
  items: ReadonlyArray<Moded>,
  selected: ReadonlySet<string>,
): ReadonlySet<string> => {
  const next = new Set(selected);
  for (const { main, deeper } of choicesOf(items)) {
    if (deeper !== null && next.has(deeper.ref)) next.delete(main.ref);
  }
  return next;
};

// Ticks or unticks rows, by their main refs (a Deeper ref names its row too).
// Ticking a row with neither mode ticked ticks its Default; one ticked already
// keeps its mode. Unticking drops both.
export const toggleRows = (
  items: ReadonlyArray<Moded>,
  selected: ReadonlySet<string>,
  refs: ReadonlyArray<string>,
  on: boolean,
): ReadonlySet<string> => {
  const partners = partnersOf(choicesOf(items));
  const next = new Set(selected);
  for (const ref of refs) {
    const partner = partners.get(ref);
    if (!on) {
      next.delete(ref);
      if (partner !== undefined) next.delete(partner);
    } else if (partner === undefined || !next.has(partner)) {
      next.add(ref);
    }
  }
  return next;
};

// Chooses a row's mode: the chosen action is ticked, the other one dropped.
export const chooseMode = (
  choice: Choice<Moded>,
  selected: ReadonlySet<string>,
  mode: Mode,
): ReadonlySet<string> => {
  if (choice.deeper === null) return selected;
  const [on, off] =
    mode === "Deeper" ? [choice.deeper.ref, choice.main.ref] : [choice.main.ref, choice.deeper.ref];
  const next = new Set([...selected, on]);
  next.delete(off);
  return next;
};

// The selection as rows see it: a row whose Deeper action is ticked counts as
// ticked by its main ref (for a folder's or category's tri-state checkbox).
export const rowsTicked = (
  items: ReadonlyArray<Moded>,
  selected: ReadonlySet<string>,
): ReadonlySet<string> =>
  new Set(
    choicesOf(items).flatMap((choice) =>
      chosenOf(choice, selected) === null ? [] : [choice.main.ref],
    ),
  );

export interface Totals {
  readonly count: number;
  readonly bytes: number;
}

// What the selection frees: each row's chosen mode, once.
export const totalsOf = (items: ReadonlyArray<Moded>, selected: ReadonlySet<string>): Totals =>
  choicesOf(items).reduce<Totals>(
    (sum, choice) => {
      const chosen = chosenOf(choice, selected);
      return chosen === null ? sum : { count: sum.count + 1, bytes: sum.bytes + chosen.frees };
    },
    { count: 0, bytes: 0 },
  );
