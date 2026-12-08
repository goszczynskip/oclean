// The selection oracle's model of the panel's figures: each row's "selected
// of the most it could free" in one format (what a ticked whole removal
// takes reads "included"; owner decision 2026-12-05), and
// the bottom bar's "Clean X of Y" in its words: MB below a GB, else GB to a
// tenth, "<0.1" for a sliver, "≥ " before what is the least it frees.
import { differs, type Verdict } from "@tanstack/oracles";
import {
  couldOf,
  covered,
  type GroupRow,
  groupCovered,
  leavesOf,
  type ModelOwner,
  mostOf,
  scopeOf,
  type State,
} from "./panelModel.ts";
import { runnable, takersOf } from "./settle.ts";

const MB = 1e6;
const GB = 1e9;

const mb = (bytes: number) => (bytes > 0 ? Math.max(1, Math.round(bytes / MB)) : 0);

const mark = (yes: boolean) => (yes ? "≥ " : "");

export const cleanWords = (x: number, y: number, atLeast: { x: boolean; y: boolean }) => {
  if (y >= 995 * MB) {
    const figure = x === 0 ? "0" : x < 50 * MB ? "<0.1" : (x / GB).toFixed(1);
    return `Clean ${mark(atLeast.x)}${figure} of ${mark(atLeast.y)}${(y / GB).toFixed(1)} GB`;
  }
  return `Clean ${mark(atLeast.x)}${mb(x)} of ${mark(atLeast.y)}${mb(y)} MB`;
};

const plural = (n: number, word: string) =>
  `${n} ${n === 1 ? word : word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;

// The bar's words beside Clean: what is picked, in how many categories.
export const hintOf = (sent: number, categories: number) =>
  sent === 0
    ? "Select what to clean · tick categories or items"
    : `${plural(sent, "item")} in ${plural(categories, "category")}`;

// While the categories are read: no total, nothing to clean yet.
export const READING = {
  hint: "Reading what was measured…",
  button: "Clean",
  enabled: false,
  picked: false,
  forGood: 0,
};

export interface RowFigure {
  readonly node: string;
  readonly owner: string;
  readonly kind: "root" | "leaf" | "group";
  readonly group: GroupRow | null;
  readonly figure: unknown;
}

// Inside a whole removal of the owner's scope that is not ticked: a dash.
const inScopeWhole = (owner: ModelOwner, id: string, state: State) => {
  const action = runnable(owner.spec).find((one) => one.id === id);
  const scope = scopeOf(owner, state);
  return (
    action !== undefined && [...takersOf(owner.spec, action)].some((taker) => scope.has(taker))
  );
};

const leafFigure = (owner: ModelOwner, id: string, state: State, row = true) => {
  if (covered(owner, id, state.sel)) return { _tag: "Included" };
  if (row && inScopeWhole(owner, id, state)) return { _tag: "Dash" };
  const frees = runnable(owner.spec).find((one) => one.id === id)?.frees ?? null;
  const picked = state.sel.has(id);
  return {
    _tag: "Of",
    selected: picked ? (frees ?? 0) : 0,
    could: frees ?? 0,
    atLeast: { selected: picked && frees === null, total: frees === null },
  };
};

const rootFigure = (owner: ModelOwner, state: State) => {
  if (owner.standalone) return leafFigure(owner, leavesOf(owner)[0] ?? "", state, false);
  const picked = runnable(owner.spec).filter(
    (one) => state.sel.has(one.id) && !covered(owner, one.id, state.sel),
  );
  const could = couldOf(owner);
  return {
    _tag: "Of",
    selected: picked.reduce((total, one) => total + (one.frees ?? 0), 0),
    could: could.bytes,
    atLeast: { selected: picked.some((one) => one.frees === null), total: !could.known },
  };
};

const pickedIn = (owner: ModelOwner, state: State, group: GroupRow) =>
  runnable(owner.spec).filter(
    (one) =>
      group.leaves.includes(one.id) && state.sel.has(one.id) && !covered(owner, one.id, state.sel),
  );

// A layer: included when a ticked whole removal above takes it, a dash when
// one of the owner's scope does, unticked; else what is picked of the most
// it could free.
const groupFigure = (owner: ModelOwner, state: State, group: GroupRow) => {
  if (groupCovered(owner, group, state.sel)) return { _tag: "Included" };
  const inner = group.leaves.filter((id) => id !== group.whole);
  if (inner.length > 0 && inner.every((id) => inScopeWhole(owner, id, state))) {
    return { _tag: "Dash" };
  }
  const could = mostOf(owner, group.leaves);
  const picked = pickedIn(owner, state, group);
  return {
    _tag: "Of",
    selected: picked.reduce((total, one) => total + (one.frees ?? 0), 0),
    could: could.bytes,
    atLeast: { selected: picked.some((one) => one.frees === null), total: !could.known },
  };
};

const wantOf = (owner: ModelOwner, state: State, row: RowFigure) => {
  if (row.kind === "root") return rootFigure(owner, state);
  if (row.kind === "leaf") return leafFigure(owner, row.node, state);
  return row.group === null ? null : groupFigure(owner, state, row.group);
};

// Each row's figure; a row a ticked whole removal above takes reads
// "included" (a layer's own sizes outside the stop are not judged here).
export const figuresAgree = (
  owners: ReadonlyMap<string, ModelOwner>,
  state: State,
  rows: ReadonlyArray<RowFigure>,
): Verdict | undefined => {
  for (const row of rows) {
    const owner = owners.get(row.owner);
    if (owner === undefined) continue;
    const want = wantOf(owner, state, row);
    if (want === null) continue;
    const verdict = differs(
      "state",
      "L2 each row shows what it frees of the most it could (L5), in one format, what a ticked whole removal takes reads included",
      row.figure,
      want,
      row.node,
    );
    if (verdict !== undefined) return verdict;
  }
  return undefined;
};
