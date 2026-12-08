// A category's depth, as its row's segment picks it for every owner at once (owner decision
// 2026-12-05). Its positions are the server's stops its owners have, in depth order, after "None";
// picking one puts each owner at its deepest stop no deeper than it that takes something (a
// whole removal only at Whole, the deepest), an owner with none out, an owner the server gave no
// stops left as it is. A way its driver withholds is never picked. The segment lights the
// position that would change nothing, else shows mixed.
// Laws: tests/oracles/selection.oracle.test.ts (P1–P4)
import { type Pick, setStop, stopUsable } from "./pick.ts";
import { dropLeaves, pickLeaves } from "./ticks.ts";
import { type CategoryTree, type Group, leavesOf, type StopId, type TreeNode } from "./types.ts";

export type Position = "None" | StopId;

export interface Preset {
  readonly id: Position;
  readonly label: string;
}

const DEPTHS: ReadonlyArray<StopId> = ["Safe", "Deeper", "Whole"];

// When owners call one depth differently (Delete app, Remove leftovers).
const PLAIN: Record<StopId, string> = { Safe: "Safe", Deeper: "Deeper", Whole: "Remove" };

const depth = (id: StopId) => DEPTHS.indexOf(id);

const withStops = (root: TreeNode): root is Group => root._tag === "Group" && root.stops.length > 0;

// The stops of an owner that take something: by index, with their ids.
const usable = (owner: Group) =>
  owner.stops.flatMap((stop, at) => (stopUsable(owner, at) ? [{ at, stop }] : []));

// The depths an owner can be put at: a group's usable stops, the server's
// stops of an owner that stands as one leaf.
const depthsOf = (root: TreeNode): ReadonlyArray<StopId> =>
  root._tag === "Leaf"
    ? root.stopIds
    : withStops(root)
      ? usable(root).map((one) => one.stop.id)
      : [];

const labelOf = (tree: CategoryTree, id: StopId) => {
  const labels = new Set(
    tree.roots.flatMap((root) =>
      withStops(root)
        ? usable(root).flatMap((one) => (one.stop.id === id ? [one.stop.label] : []))
        : [],
    ),
  );
  const [only, ...rest] = labels;
  return only !== undefined && rest.length === 0 ? only : PLAIN[id];
};

export const presetsOf = (tree: CategoryTree): ReadonlyArray<Preset> => {
  const had = new Set(tree.roots.flatMap((root) => depthsOf(root)));
  return [
    { id: "None", label: "None" },
    ...DEPTHS.filter((id) => had.has(id)).map((id) => ({ id, label: labelOf(tree, id) })),
  ];
};

// The owner's stop for a position: its deepest usable stop no deeper; -1
// for none.
const stopFor = (owner: Group, position: StopId) =>
  usable(owner).findLast((one) => depth(one.stop.id) <= depth(position))?.at ?? -1;

const putAt = (pick: Pick, root: TreeNode, position: StopId): Pick => {
  if (root._tag === "Leaf") {
    const fits = root.stopIds.some((id) => depth(id) <= depth(position));
    return fits ? pickLeaves(pick, [root]) : dropLeaves(pick, [root]);
  }
  if (!withStops(root)) return pick;
  const at = stopFor(root, position);
  return at === -1 ? dropLeaves(pick, leavesOf(root)) : setStop(pick, root, at);
};

export const applyPreset = (pick: Pick, tree: CategoryTree, position: Position): Pick =>
  position === "None"
    ? dropLeaves(
        pick,
        tree.roots.flatMap((root) => leavesOf(root)),
      )
    : tree.roots.reduce((next, root) => putAt(next, root, position), pick);

const sameSel = (a: Pick, b: Pick) =>
  a.sel.size === b.sel.size && [...a.sel].every((id) => b.sel.has(id));

// The position every owner agrees on; null: mixed.
export const presetOf = (pick: Pick, tree: CategoryTree): Position | null =>
  presetsOf(tree).find((preset) => sameSel(applyPreset(pick, tree, preset.id), pick))?.id ?? null;
