// Laws: tests/oracles/selection.oracle.test.ts (L4, L8)
import {
  canPutIn,
  coveredBy,
  EMPTY_PICK,
  ownerMode,
  type Pick,
  type Root,
  setStop,
  stopLeaves,
  stopOf,
} from "./pick.ts";
import {
  type CategoryTree,
  type Group,
  type Leaf,
  leavesOf,
  type TreeNode,
  wholeOf,
} from "./types.ts";
import type { Tick } from "../../ui/tick.ts";

const taken = (pick: Pick, leaf: Leaf) => pick.sel.has(leaf.id) || coveredBy(pick, leaf) !== null;

const ids = (leaves: ReadonlyArray<Leaf>) => new Set(leaves.map((leaf) => leaf.id));

const withSel = (pick: Pick, sel: ReadonlySet<string>): Pick => ({ sel, stop: pick.stop });

const dropping = (pick: Pick, leaves: ReadonlyArray<Leaf>): Pick => {
  const gone = ids(leaves);
  return withSel(pick, new Set([...pick.sel].filter((id) => !gone.has(id))));
};

// One way of each item: a Deeper leaf whose Default is among them stays out.
const oneWay = (leaves: ReadonlyArray<Leaf>) => {
  const all = ids(leaves);
  return leaves.filter((leaf) => !leaf.deeper || !leaf.partners.some((id) => all.has(id)));
};

// Ticks the leaves, and unticks the other way of each.
export const pickLeaves = (pick: Pick, leaves: ReadonlyArray<Leaf>): Pick => {
  const added = oneWay(leaves);
  const others = new Set(added.flatMap((leaf) => leaf.partners));
  const kept = [...pick.sel].filter((id) => !others.has(id));
  return withSel(pick, new Set([...kept, ...added.map((leaf) => leaf.id)]));
};

const OWNER_TICK = { out: "none", stop: "all", mixed: "some" } as const;

// Every group has a part: a node with only its removal is a leaf.
const groupState = (pick: Pick, group: Group): Tick => {
  const whole = wholeOf(group);
  if (whole !== null && pick.sel.has(whole.id)) return "all";
  const parts = leavesOf(group).filter((leaf) => !leaf.whole);
  if (parts.every((leaf) => taken(pick, leaf))) return "all";
  return leavesOf(group).some((leaf) => taken(pick, leaf)) ? "some" : "none";
};

// `root` is the node's owner: the root of its category it is under.
export const nodeState = (pick: Pick, node: TreeNode, root: Root): Tick => {
  if (node._tag === "Leaf") return taken(pick, node) ? "all" : "none";
  if (node === root && node.stops.length > 0) return OWNER_TICK[ownerMode(pick, node)];
  return groupState(pick, node);
};

// A layer's checkbox takes its parts; never the whole removal of a
// worktree, which only its segment takes.
const toggleGroup = (pick: Pick, group: Group): Pick => {
  const leaves = leavesOf(group);
  if (groupState(pick, group) === "all") return dropping(pick, leaves);
  return pickLeaves(
    pick,
    leaves.filter((leaf) => !leaf.whole && !leaf.rides),
  );
};

// In at its stop, or with nothing to put back: out. Otherwise back to its
// stop (an owner with no stop to put in has its checkbox off: TreeRow).
const toggleOwner = (pick: Pick, owner: Group): Pick => {
  const mode = ownerMode(pick, owner);
  const at = stopOf(pick, owner);
  if (mode === "stop" || stopLeaves(owner, at).length === 0) {
    return dropping(pick, leavesOf(owner));
  }
  return setStop(pick, owner, at);
};

export const toggleNode = (pick: Pick, node: TreeNode, root: Root): Pick => {
  if (node._tag === "Leaf") {
    return pick.sel.has(node.id) ? dropping(pick, [node]) : pickLeaves(pick, [node]);
  }
  return node === root ? toggleOwner(pick, node) : toggleGroup(pick, node);
};

export const categoryState = (pick: Pick, tree: CategoryTree): Tick => {
  const states = tree.roots.filter(canPutIn).map((root) => nodeState(pick, root, root));
  if (states.length > 0 && states.every((state) => state === "all")) return "all";
  return states.some((state) => state !== "none") ? "some" : "none";
};

const rootIn = (pick: Pick, root: Root): Pick => {
  if (!canPutIn(root)) return pick;
  if (root._tag === "Leaf") return pickLeaves(pick, [root]);
  return setStop(pick, root, stopOf(pick, root));
};

export const toggleCategory = (pick: Pick, tree: CategoryTree): Pick => {
  if (categoryState(pick, tree) === "all") {
    return dropping(
      pick,
      tree.roots.flatMap((root) => leavesOf(root)),
    );
  }
  return tree.roots.reduce(rootIn, pick);
};

// ---- a worktree's segment -----------------------------------------------------

// The worktree's stop that is lit: its removal while ticked, else the stop
// whose leaves are exactly those ticked under it; null for none.
export const worktreeStopOf = (pick: Pick, worktree: Group): number | null => {
  // A worktree has its whole stop iff it has its removal (the server's).
  const whole = worktree.stops.findIndex((stop) => stop.whole);
  const removal = wholeOf(worktree);
  if (removal !== null && pick.sel.has(removal.id)) return whole;
  const ticked = leavesOf(worktree).filter((leaf) => pick.sel.has(leaf.id));
  const at = worktree.stops.findIndex((stop, index) => {
    const leaves = stopLeaves(worktree, index);
    return (
      !stop.whole && leaves.length === ticked.length && leaves.every((l) => ticked.includes(l))
    );
  });
  return at === -1 || ticked.length === 0 ? null : at;
};

// Its removal takes it whole; any other stop resets what is ticked under it
// to exactly that stop's leaves.
export const setWorktreeStop = (pick: Pick, worktree: Group, at: number): Pick => {
  const leaves = stopLeaves(worktree, at);
  if (at === worktree.stops.findIndex((stop) => stop.whole)) return pickLeaves(pick, leaves);
  return pickLeaves(dropping(pick, leavesOf(worktree)), leaves);
};

// Forgets what is picked of these leaves (an owner ignored).
export const dropLeaves = (pick: Pick, leaves: ReadonlyArray<Leaf>): Pick => dropping(pick, leaves);

export const clearPick = (): Pick => EMPTY_PICK;
