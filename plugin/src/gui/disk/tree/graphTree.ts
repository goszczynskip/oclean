import type { ItemNode } from "../../../rpc.ts";
import type { ItemAction, MeasureItem } from "../../../rpc.ts";
import { pullRequestOf } from "../contract.ts";
import { human } from "../../words.ts";
import {
  bySiblingOrder,
  isBranch,
  partnersOf,
  runnable,
  shownUnderOf,
  subtreeBytes,
  takenByOf,
} from "./graph.ts";
import { type LeafOptions, leafOf, tipRows } from "./leaf.ts";
import { stopDefsOf } from "./stopDefs.ts";
import { type BranchMark, type Group, type GroupRole, leavesOf, type TreeNode } from "./types.ts";

interface Built {
  readonly item: MeasureItem;
  readonly nodes: ReadonlyArray<ItemNode>;
  readonly top: string;
  readonly bytes: ReadonlyMap<string, number>;
  readonly under: ReadonlyMap<string, string | null>;
  readonly actions: ReadonlyMap<string, ReadonlyArray<ItemAction>>;
  readonly takenBy: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly partners: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly branches: ReadonlyMap<string, ItemNode>;
}

const branchFacts = (node: ItemNode | undefined) =>
  node?.facts._tag === "Branch" ? node.facts : null;

const branchMarkOf = (node: ItemNode): BranchMark => ({
  location: node.location,
  pr: pullRequestOf(branchFacts(node)?.pr ?? null),
});

const worktreeMarkOf = (built: Built, node: ItemNode): BranchMark | null => {
  if (node.facts._tag !== "Worktree" || node.facts.branch === null) return null;
  const branch = branchFacts(built.branches.get(node.facts.branch));
  return { location: null, pr: pullRequestOf(branch?.pr ?? null) };
};

const roleOf = (built: Built, node: ItemNode): GroupRole => {
  if (node.id === built.top) return "Owner";
  return node.facts._tag === "Worktree" ? "Worktree" : "Layer";
};

const subOf = (built: Built, node: ItemNode) => {
  if (node.id === built.top) return built.item.detail;
  if (node.facts._tag === "Worktree") return node.facts.path;
  return null;
};

const leafFor = (
  built: Built,
  action: ItemAction,
  options: Pick<LeafOptions, "label" | "branch" | "rides"> = {},
) =>
  leafOf(action, {
    owner: built.item.label,
    takenBy: built.takenBy.get(action.id) ?? [],
    partners: built.partners.get(action.id) ?? [],
    ...options,
  });

// On the owner itself, an action that is not its whole removal and frees
// nothing it can tell (an archive before the repository goes, `git gc`) is
// no row of its own ("0 of 0 MB"): the stops that take it carry it.
const ridesWithStops = (action: ItemAction) =>
  action.node?.whole !== true && (action.frees === null || action.frees === 0);

const groupOf = (built: Built, node: ItemNode, children: ReadonlyArray<TreeNode>): Group => {
  const bytes = built.bytes.get(node.id) ?? 0;
  const dirty = node.facts._tag === "Worktree" ? (node.facts.dirty ?? 0) : 0;
  const leaves = children.flatMap((child) => leavesOf(child));
  return {
    _tag: "Group",
    id: `${built.item.key}/${node.id}`,
    role: roleOf(built, node),
    label: node.id === built.top ? built.item.label : node.label,
    sub: subOf(built, node),
    bytes,
    bundle: null,
    ignoreKey: null,
    kept: null,
    branch: worktreeMarkOf(built, node),
    dirty,
    main: node.facts._tag === "Worktree" && node.facts.main,
    stops: node.id === built.top ? [] : stopDefsOf(node.stops ?? [], leaves),
    children,
    tip: tipRows([
      ["About", subOf(built, node)],
      ["On disk", human(bytes)],
      ["Uncommitted", dirty > 0 ? `${dirty} files with changes` : null],
    ]),
  };
};

const BRANCHES = "branches";

// The branches no worktree has, as one layer of the repository.
const branchLayer = (built: Built, branches: ReadonlyArray<TreeNode>): Group => ({
  _tag: "Group",
  id: `${built.item.key}/${BRANCHES}`,
  role: "Layer",
  label: "Branches without a worktree",
  sub: null,
  bytes: 0,
  bundle: null,
  ignoreKey: null,
  kept: null,
  branch: null,
  dirty: 0,
  main: false,
  stops: [],
  children: branches,
  tip: tipRows([["About", "Local branches and branches on the remote"]]),
});

const nodeTree = (built: Built, node: ItemNode): TreeNode | null => {
  const mine = built.actions.get(node.id) ?? [];
  const kids = built.nodes
    .filter((one) => built.under.get(one.id) === node.id)
    .toSorted(bySiblingOrder);
  const children = kids.flatMap((one) => {
    const tree = nodeTree(built, one);
    return tree === null ? [] : [{ node: one, tree }];
  });
  const [only] = mine;
  if (
    children.length === 0 &&
    mine.length === 1 &&
    only !== undefined &&
    !(node.id === built.top)
  ) {
    // Removing the node is all the leaf does: nothing else below it to take.
    return {
      ...leafFor(built, only, {
        label: node.label,
        branch: isBranch(node) ? branchMarkOf(node) : null,
      }),
      whole: false,
    };
  }
  const leaves = mine.map((action) =>
    leafFor(built, action, { rides: node.id === built.top && ridesWithStops(action) }),
  );
  if (leaves.length === 0 && children.length === 0) return null;
  const branchKids = node.facts._tag === "Repo" ? children.filter((one) => isBranch(one.node)) : [];
  const rest = children.filter((one) => !branchKids.includes(one)).map((one) => one.tree);
  const grouped =
    branchKids.length === 0
      ? rest
      : [
          ...rest,
          branchLayer(
            built,
            branchKids.map((one) => one.tree),
          ),
        ];
  return groupOf(built, node, [...leaves, ...grouped]);
};

// The owner's own row over several top nodes.
const OWNER = "";

const toppedOf = (item: MeasureItem, nodes: ReadonlyArray<ItemNode>) => {
  const tops = nodes.filter((node) => node.parent === null);
  if (tops.length <= 1) return { nodes, top: tops[0] };
  const top: ItemNode = {
    id: OWNER,
    parent: null,
    label: item.label,
    facts: { _tag: "Part", kind: "Part" },
    holder: null,
    location: null,
  };
  const under = (node: ItemNode): ItemNode =>
    node.parent === null ? { ...node, parent: { _tag: "Node", id: OWNER } } : node;
  return { nodes: [top, ...nodes.map((node) => under(node))], top };
};

// The owner's tree; null without a graph or without anything to take.
export const graphTree = (item: MeasureItem): Group | null => {
  const { nodes, top } = toppedOf(item, item.nodes ?? []);
  if (top === undefined) return null;
  const known = new Set(nodes.map((node) => node.id));
  const placed = Map.groupBy(runnable(item), (action) => {
    const at = action.node?.id;
    return at !== undefined && known.has(at) ? at : top.id;
  });
  const built: Built = {
    item,
    nodes,
    top: top.id,
    bytes: subtreeBytes(item, nodes, top.id === OWNER ? OWNER : null),
    under: shownUnderOf(nodes),
    actions: placed,
    takenBy: takenByOf(item, nodes),
    partners: partnersOf(item),
    branches: new Map(
      nodes.flatMap((node) =>
        node.facts._tag === "Branch" ? [[node.facts.name, node] as const] : [],
      ),
    ),
  };
  const tree = nodeTree(built, top);
  return tree?._tag === "Group" ? tree : null;
};
