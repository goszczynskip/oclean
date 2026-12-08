// Every row's figure is "X of Y" in one format; Y is the most it can free (pick.ts mostOf).
// Laws: tests/oracles/selection.oracle.test.ts (L2, L3, L5)
import type { StepCategory } from "../../../rpc.ts";
import type { ChosenAction } from "../cleanModel.ts";
import {
  effective,
  mostOf,
  type Pick,
  type Root,
  scopeWholeOf,
  selectedBytes,
  selectedKnown,
} from "./pick.ts";
import { type CategoryTree, type Leaf, leavesOf, type TreeNode } from "./types.ts";

const MB = 1e6;
const GB = 1e9;

const mb = (bytes: number) => (bytes > 0 ? Math.max(1, Math.round(bytes / MB)) : 0);

// Which side of "X of Y" is the least it frees, not all of it.
export interface AtLeast {
  readonly selected: boolean;
  readonly total: boolean;
}

export const EXACT: AtLeast = { selected: false, total: false };

const atLeastMark = (yes: boolean) => (yes ? "≥ " : "");

// "1.2", " of 17.2 GB": the figure and the rest, so the figure can stand out.
export const ofParts = (
  selected: number,
  total: number,
  atLeast: AtLeast = EXACT,
): readonly [string, string] => {
  const mark = atLeastMark(atLeast.selected);
  const of = ` of ${atLeastMark(atLeast.total)}`;
  if (total >= 995 * MB) {
    const figure = selected === 0 ? "0" : selected < 50 * MB ? "<0.1" : (selected / GB).toFixed(1);
    return [`${mark}${figure}`, `${of}${(total / GB).toFixed(1)} GB`];
  }
  return [`${mark}${mb(selected)}`, `${of}${mb(total)} MB`];
};

export const ofText = (selected: number, total: number, atLeast: AtLeast = EXACT) =>
  ofParts(selected, total, atLeast).join("");

export type Figure =
  | {
      readonly _tag: "Of";
      readonly selected: number;
      readonly could: number;
      readonly atLeast: AtLeast;
    }
  // Taken by a ticked whole removal.
  | { readonly _tag: "Included" }
  // Inside a whole removal of the owner's stop that is not ticked.
  | { readonly _tag: "Dash" };

// A leaf a ticked whole removal takes is in its owner's scope: nodeFigure
// shows it included.
const leafFigure = (pick: Pick, leaf: Leaf): Figure => {
  const picked = effective(pick, leaf);
  return {
    _tag: "Of",
    selected: picked ? leaf.frees : 0,
    could: leaf.frees,
    atLeast: { selected: picked && !leaf.known, total: !leaf.known },
  };
};

// `root` is the node's owner, the root of its category it is under.
export const nodeFigure = (pick: Pick, root: Root, node: TreeNode): Figure => {
  const whole = scopeWholeOf(pick, root, node);
  if (whole !== null) return pick.sel.has(whole.id) ? { _tag: "Included" } : { _tag: "Dash" };
  if (node._tag === "Leaf") return leafFigure(pick, node);
  const free = mostOf(node);
  return {
    _tag: "Of",
    selected: selectedBytes(pick, node),
    could: free.bytes,
    atLeast: { selected: !selectedKnown(pick, node), total: !free.known },
  };
};

// Its owners hold no byte in common (each byte has one owner): their most,
// added up.
export const categoryCould = (tree: CategoryTree) =>
  tree.roots.reduce((total, root) => total + mostOf(root).bytes, 0);

// Whether the category's could free is all it frees.
export const categoryKnown = (tree: CategoryTree) => tree.roots.every((root) => mostOf(root).known);

export const categorySelected = (pick: Pick, tree: CategoryTree) =>
  tree.roots.reduce((total, root) => total + selectedBytes(pick, root), 0);

// Which side of the category's "X of Y" is the least it frees.
export const categoryAtLeast = (pick: Pick, tree: CategoryTree): AtLeast => ({
  selected: !tree.roots.every((root) => selectedKnown(pick, root)),
  total: !categoryKnown(tree),
});

// What Clean runs: the picked leaves a whole removal does not already take.
export const chosenOf = (
  pick: Pick,
  trees: ReadonlyArray<CategoryTree>,
): ReadonlyArray<ChosenAction> =>
  trees.flatMap((tree) =>
    tree.roots.flatMap((root) =>
      leavesOf(root)
        .filter((leaf) => effective(pick, leaf))
        .map((leaf) => ({
          id: leaf.id,
          label: leaf === root ? leaf.label : `${root.label}: ${leaf.label}`,
          category: tree.category,
          frees: leaf.frees,
          known: leaf.known,
          destructive: leaf.destructive,
        })),
    ),
  );

// What is selected in each category, for the bar's hatched shares.
export const selectedByCategory = (
  pick: Pick,
  trees: ReadonlyArray<CategoryTree>,
): ReadonlyMap<StepCategory, number> =>
  new Map(trees.map((tree) => [tree.category, categorySelected(pick, tree)] as const));

export interface BottomBar {
  readonly hint: string;
  readonly button: string;
  readonly enabled: boolean;
  // Something is picked: Clear shows.
  readonly picked: boolean;
  // How many of the picked remove something for good.
  readonly forGood: number;
}

const count = (n: number, word: string) =>
  `${n} ${n === 1 ? word : word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;

export const EMPTY_HINT = "Select what to clean · tick categories or items";

export const READING_HINT = "Reading what was measured…";

const READING: BottomBar = {
  hint: READING_HINT,
  button: "Clean",
  enabled: false,
  picked: false,
  forGood: 0,
};

// `trees`: every category's tree, or null while they are being read.
export const bottomBarOf = (pick: Pick, trees: ReadonlyArray<CategoryTree> | null): BottomBar => {
  if (trees === null) return READING;
  const chosen = chosenOf(pick, trees);
  const total = trees.reduce((sum, tree) => sum + categoryCould(tree), 0);
  const selected = chosen.reduce((sum, one) => sum + one.frees, 0);
  const categories = new Set(chosen.map((one) => one.category)).size;
  const forGood = chosen.filter((one) => one.destructive).length;
  const hint =
    chosen.length === 0
      ? EMPTY_HINT
      : `${count(chosen.length, "item")} in ${count(categories, "category")}`;
  return {
    hint,
    button: `Clean ${ofText(selected, total, {
      selected: chosen.some((one) => !one.known),
      total: trees.some((tree) => !categoryKnown(tree)),
    })}`,
    enabled: chosen.length > 0,
    picked: pick.sel.size > 0,
    forGood,
  };
};
