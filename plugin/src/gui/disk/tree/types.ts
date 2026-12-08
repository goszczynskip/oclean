import type { ItemKept, StepCategory } from "../../../rpc.ts";
import type { BranchLocation, PullRequest } from "../contract.ts";

export type Risk = "Low" | "Medium" | "High" | "External";

// "Why & what happens", as label and words; empty rows are left out.
export type TipRows = ReadonlyArray<readonly [string, string]>;

export interface Leaf {
  readonly _tag: "Leaf";
  // The action's id: unique in a measurement.
  readonly id: string;
  readonly label: string;
  // What it frees; the least it frees when only its tool knows (`known`).
  readonly frees: number;
  readonly known: boolean;
  readonly risk: Risk;
  readonly destructive: boolean;
  // It removes the node it sits on whole (no row of its own).
  readonly whole: boolean;
  // Something the owner itself does that frees nothing it can tell (the
  // archive made before a repository goes, `git gc`): no row of its own; it
  // goes with the stops that take it.
  readonly rides: boolean;
  // The whole removals above it on this disk that take it, by id.
  readonly takenBy: ReadonlyArray<string>;
  // The node it acts on in its owner's graph; null for none.
  readonly node: string | null;
  // The other way of the same item (a Deeper action and the Default it
  // replaces): the two are never picked together. `deeper`: it is the
  // Deeper one.
  readonly partners: ReadonlyArray<string>;
  readonly deeper: boolean;
  // A branch's row: its name, where it is and its pull request.
  readonly branch: BranchMark | null;
  readonly tip: TipRows;
  // An owner that stands as this one leaf: the stops the server gave it (each
  // takes this leaf); empty for any other leaf.
  readonly stopIds: ReadonlyArray<StopId>;
}

export interface BranchMark {
  readonly location: BranchLocation | null;
  readonly pr: PullRequest | null;
}

export type GroupRole = "Owner" | "Layer" | "Worktree";

export type StopId = "Safe" | "Deeper" | "Whole";

// A depth stop as the server sent it (src/engine/stops.ts).
export interface StopDef {
  readonly id: StopId;
  readonly label: string;
  // The leaves it takes, by id.
  readonly actions: ReadonlySet<string>;
  // It removes the owner (or the worktree) whole (Delete app, Remove repo,
  // Delete VM, Remove worktree): the only stop drawn red.
  readonly whole: boolean;
  // Something it takes loses data: its label carries the risk mark.
  readonly destructive: boolean;
  // What it frees, each byte once; the least it frees unless `complete`.
  readonly frees: number;
  readonly complete: boolean;
  // Why its driver withholds it: shown greyed, takes nothing, never picked.
  readonly blocked: string | null;
}

export interface Group {
  readonly _tag: "Group";
  // Unique in the category: the item's key, then the node's id.
  readonly id: string;
  readonly role: GroupRole;
  readonly label: string;
  readonly sub: string | null;
  readonly bytes: number;
  // An app's bundle, for its icon; null for anything else.
  readonly bundle: string | null;
  // What ignoring the owner names (it keeps it: src/domain/keepList.ts); null when it cannot be.
  readonly ignoreKey: string | null;
  // An owner kept (by its keep list or a hold): shown locked, with why, in its category's Kept
  // group, where nothing of it can be picked; null for any other node.
  readonly kept: ItemKept | null;
  readonly branch: BranchMark | null;
  // Files with uncommitted changes (a worktree).
  readonly dirty: number;
  readonly main: boolean;
  // An owner's (or a worktree's) depths as the server sent them, the
  // lightest first; empty for layers and for an owner the server gave none
  // (its rows alone).
  readonly stops: ReadonlyArray<StopDef>;
  readonly children: ReadonlyArray<TreeNode>;
  readonly tip: TipRows;
}

export type TreeNode = Leaf | Group;

export interface CategoryTree {
  readonly category: StepCategory;
  // Owners, and leaves that stand alone (an owner with one action); none of them kept.
  readonly roots: ReadonlyArray<TreeNode>;
  // The owners kept, at the end of the category: shown, never picked.
  readonly kept: ReadonlyArray<Group>;
}

export const leavesOf = (node: TreeNode): ReadonlyArray<Leaf> =>
  node._tag === "Leaf" ? [node] : node.children.flatMap((child) => leavesOf(child));

// An app's owner: its row shows the app's icon (a generic one when its bundle is not known).
export const isAppOwner = (group: Group) =>
  group.role === "Owner" && (group.bundle !== null || group.id.startsWith("appFootprint/"));

// The whole removal sitting on a group, if any.
export const wholeOf = (group: Group): Leaf | null =>
  group.children.find((child): child is Leaf => child._tag === "Leaf" && child.whole) ?? null;

// The children a group shows as rows: an owner's or a worktree's whole
// removal has none (its stop or segment drives it), nor what rides with an
// owner's stops; a layer's whole removal has its row.
export const shownChildren = (group: Group): ReadonlyArray<TreeNode> =>
  group.role === "Layer"
    ? group.children
    : group.children.filter((child) => !(child._tag === "Leaf" && (child.whole || child.rides)));

// What can be taken in the category at all.
export const actionable = (tree: CategoryTree) => tree.roots.length > 0;
