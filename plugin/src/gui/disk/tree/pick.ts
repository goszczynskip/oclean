// Laws: tests/oracles/selection.oracle.test.ts (L1–L5)
import { type Group, type Leaf, leavesOf, type TreeNode, wholeOf } from "./types.ts";

export interface Pick {
  readonly sel: ReadonlySet<string>;
  // Each owner's stop, by owner id; an owner not here is at its first.
  readonly stop: ReadonlyMap<string, number>;
}

export const EMPTY_PICK: Pick = { sel: new Set(), stop: new Map() };

// An owner is a root of its category: a group, or a leaf that stands alone.
export type Root = TreeNode;

const sum = (values: ReadonlyArray<number>) => values.reduce((total, one) => total + one, 0);

// The ticked whole removal that takes this leaf, if any.
export const coveredIn = (leaf: Leaf, ids: ReadonlySet<string>): string | null =>
  leaf.takenBy.find((id) => ids.has(id)) ?? null;

export const coveredBy = (pick: Pick, leaf: Leaf) => coveredIn(leaf, pick.sel);

// The leaves of a set that count: not taken by a whole removal among them.
const counted = (leaves: ReadonlyArray<Leaf>) => {
  const ids = new Set(leaves.map((leaf) => leaf.id));
  return leaves.filter((leaf) => coveredIn(leaf, ids) === null);
};

// What a set of leaves frees, each byte once.
export const setSize = (leaves: ReadonlyArray<Leaf>) =>
  sum(counted(leaves).map((leaf) => leaf.frees));

// Whether that is all it frees: no leaf that counts frees what only its tool
// knows.
export const setKnown = (leaves: ReadonlyArray<Leaf>) =>
  counted(leaves).every((leaf) => leaf.known);

export const effective = (pick: Pick, leaf: Leaf) =>
  pick.sel.has(leaf.id) && coveredBy(pick, leaf) === null;

const effectiveOf = (pick: Pick, node: TreeNode) =>
  leavesOf(node).filter((leaf) => effective(pick, leaf));

export const selectedBytes = (pick: Pick, node: TreeNode) =>
  sum(effectiveOf(pick, node).map((leaf) => leaf.frees));

export const selectedKnown = (pick: Pick, node: TreeNode) =>
  effectiveOf(pick, node).every((leaf) => leaf.known);

const without = (sel: ReadonlySet<string>, leaves: ReadonlyArray<Leaf>) => {
  const ids = new Set(leaves.map((leaf) => leaf.id));
  return new Set([...sel].filter((id) => !ids.has(id)));
};

const withAll = (sel: ReadonlySet<string>, leaves: ReadonlyArray<Leaf>) =>
  new Set([...sel, ...leaves.map((leaf) => leaf.id)]);

// ---- owners and their stops ---------------------------------------------------

// The leaves a group's stop takes; none for no stop (-1, or an owner the
// server gave no stops).
export const stopLeaves = (group: Group, at: number): ReadonlyArray<Leaf> => {
  const stop = group.stops[at];
  if (stop === undefined) return [];
  return leavesOf(group).filter((leaf) => stop.actions.has(leaf.id));
};

// A stop that takes something: never one its driver withholds (it takes
// nothing; its segment is shown greyed, with why).
export const stopUsable = (group: Group, at: number) => stopLeaves(group, at).length > 0;

// The stop an owner's checkbox (or its category's) puts it in at: the first
// that takes something, never its whole removal, which only its own segment
// picks. -1: none (no stops, or only its whole removal).
const firstUsable = (owner: Group) =>
  owner.stops.findIndex((stop, at) => !stop.whole && stopUsable(owner, at));

// Whether a whole stop's removal is ticked.
const wholeTicked = (pick: Pick, owner: Group, at: number) =>
  stopLeaves(owner, at).some((leaf) => leaf.whole && pick.sel.has(leaf.id));

// The owner's stop: the one chosen; a whole removal only while it is ticked
// (once untaken, its checkbox or a row never puts the owner back in whole).
export const stopOf = (pick: Pick, owner: Group) => {
  const chosen = pick.stop.get(owner.id);
  if (chosen === undefined) return firstUsable(owner);
  const whole = owner.stops.findIndex((stop) => stop.whole);
  return chosen !== whole || wholeTicked(pick, owner, chosen) ? chosen : firstUsable(owner);
};

// Whether the owner's checkbox can put it in by itself.
export const canPutIn = (owner: Root) =>
  owner._tag === "Leaf" || stopUsable(owner, firstUsable(owner));

const sameLeaves = (a: ReadonlyArray<Leaf>, b: ReadonlyArray<Leaf>) =>
  a.length === b.length && a.every((leaf) => b.includes(leaf));

export type OwnerMode = "out" | "stop" | "mixed";

export const ownerMode = (pick: Pick, owner: Group): OwnerMode => {
  const chosen = leavesOf(owner).filter((leaf) => pick.sel.has(leaf.id));
  if (chosen.length === 0) return "out";
  return sameLeaves(chosen, stopLeaves(owner, stopOf(pick, owner))) ? "stop" : "mixed";
};

export const setStop = (pick: Pick, owner: Group, at: number): Pick => ({
  sel: withAll(without(pick.sel, leavesOf(owner)), stopLeaves(owner, at)),
  stop: new Map([...pick.stop, [owner.id, at]]),
});

// An owner's scope: its stop, plus what was ticked by hand beyond it.
export const scopeOf = (pick: Pick, owner: Group): ReadonlyArray<Leaf> => {
  const atStop = stopLeaves(owner, stopOf(pick, owner));
  const byHand = leavesOf(owner).filter((leaf) => pick.sel.has(leaf.id));
  return [...new Set([...atStop, ...byHand])];
};

// The most a row can free by any of its ways (owner decision 2026-12-05):
// every way it offers taken at its deepest, each byte once (of the two ways
// of one item the Deeper one, what a whole removal takes counted as the
// removal). A way its driver withholds is no leaf: it never counts. The pick
// does not change it.
export interface Could {
  readonly bytes: number;
  // False: the least it frees (a tool alone knows some of it).
  readonly known: boolean;
}

export const mostOf = (node: TreeNode): Could => {
  const leaves = leavesOf(node);
  const deeper = new Set(leaves.filter((leaf) => leaf.deeper).map((leaf) => leaf.id));
  const deepest = leaves.filter(
    (leaf) => leaf.deeper || !leaf.partners.some((id) => deeper.has(id)),
  );
  return { bytes: setSize(deepest), known: setKnown(deepest) };
};

// The whole removal in the owner's scope that takes all of a group (not its
// own), if any.
export const scopeWholeOf = (pick: Pick, root: Root, node: TreeNode): Leaf | null => {
  if (root._tag === "Leaf" || node === root) return null;
  const scope = scopeOf(pick, root).filter((leaf) => leaf.whole);
  const ids = new Set(scope.map((leaf) => leaf.id));
  const own = node._tag === "Group" ? wholeOf(node) : null;
  // Every leaf of a group but its own removal: a node with nothing else is a leaf.
  const takers = leavesOf(node)
    .filter((leaf) => leaf !== own)
    .map((leaf) => coveredIn(leaf, ids));
  if (takers.includes(null)) return null;
  return scope.find((leaf) => leaf.id === takers[0]) ?? null;
};
