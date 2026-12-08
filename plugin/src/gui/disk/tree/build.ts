// Laws: tests/oracles/selection.oracle.test.ts (L8: an owner stands as one row iff its one action
// is every stop it has)
import type { ItemKept, ToolUsage } from "../../../rpc.ts";
import type { MeasureItem, StepCategory } from "../../../rpc.ts";
import { usedByOf } from "../toolsModel.ts";
import { ago, human } from "../../words.ts";
import { partnersOf, runnable, takenByOf } from "./graph.ts";
import { graphTree } from "./graphTree.ts";
import { leafOf, tipRows } from "./leaf.ts";
import { stopDefsOf } from "./stopDefs.ts";
import { type CategoryTree, type Group, leavesOf, type TreeNode } from "./types.ts";

export interface BuildOptions {
  readonly now: number;
  readonly tools: ReadonlyArray<ToolUsage>;
  // How the owner is kept now (the server's read, with what was done here since); null when not.
  readonly keptOf: (item: MeasureItem) => ItemKept | null;
}

const usedWords = (item: MeasureItem, now: number) =>
  item.lastUsed === null ? null : `last used ${ago(item.lastUsed, now)}`;

const ownerSub = (item: MeasureItem, options: BuildOptions) => {
  const parts = [item.detail, usedWords(item, options.now), usedByOf(item, options.tools)];
  const shown = parts.filter((part) => part !== null && part !== "");
  return shown.length === 0 ? null : shown.join(" · ");
};

const flatOwner = (item: MeasureItem): Group => {
  const takenBy = takenByOf(item, []);
  const partners = partnersOf(item);
  const children = runnable(item).map((action) =>
    leafOf(action, {
      owner: item.label,
      takenBy: takenBy.get(action.id) ?? [],
      partners: partners.get(action.id) ?? [],
    }),
  );
  return {
    _tag: "Group",
    id: item.key,
    role: "Owner",
    label: item.label,
    sub: item.detail,
    bytes: item.bytes,
    bundle: null,
    ignoreKey: null,
    kept: null,
    branch: null,
    dirty: 0,
    main: false,
    stops: [],
    children,
    tip: [],
  };
};

// Its one leaf is every stop the server gave it: ticking the leaf is the
// same as putting the owner in at its stop.
// (A stop holds only runnable actions, so each is that leaf's.)
const standsAlone = (item: MeasureItem, owner: Group) => {
  const [only, ...rest] = owner.children;
  const stops = item.stops ?? [];
  return (
    item.category !== "Apps" &&
    only !== undefined &&
    rest.length === 0 &&
    only._tag === "Leaf" &&
    !only.whole &&
    stops.length > 0 &&
    stops.every((stop) => stop.blocked === null && stop.actions.every((id) => id === only.id))
  );
};

const ownerTip = (item: MeasureItem, owner: Group, sub: string | null) =>
  tipRows([
    ["Owner", item.label],
    ["About", sub],
    ["Where", item.path],
    ["On disk", human(item.bytes)],
    ...owner.tip.filter(([label]) => label === "Uncommitted"),
  ]);

const ownerOf = (item: MeasureItem, options: BuildOptions): TreeNode | null => {
  const kept = options.keptOf(item);
  if (kept === null && runnable(item).length === 0) return null;
  const graph = graphTree(item);
  const tree = graph ?? flatOwner(item);
  const [only] = tree.children;
  if (kept === null && graph === null && standsAlone(item, tree) && only?._tag === "Leaf") {
    const stopIds = (item.stops ?? []).map((stop) => stop.id);
    return { ...only, label: item.label, tip: [...only.tip], stopIds };
  }
  const sub = ownerSub(item, options);
  const apps = item.category === "Apps";
  return {
    ...tree,
    id: item.key,
    sub,
    bytes: Math.max(tree.bytes, item.bytes),
    bundle: apps ? item.path : null,
    ignoreKey: item.keepable && kept === null ? item.key : null,
    kept,
    stops: stopDefsOf(item.stops ?? [], leavesOf(tree)),
    tip: ownerTip(item, tree, sub),
  };
};

const sizeOf = (node: TreeNode) => (node._tag === "Leaf" ? node.frees : node.bytes);

const bySize = (a: TreeNode, b: TreeNode) =>
  sizeOf(b) - sizeOf(a) || a.label.localeCompare(b.label);

const isKept = (node: TreeNode): node is Group => node._tag === "Group" && node.kept !== null;

export const categoryTree = (
  category: StepCategory,
  items: ReadonlyArray<MeasureItem>,
  options: BuildOptions,
): CategoryTree => {
  const owners = items
    .filter((item) => item.category === category)
    .flatMap((item) => {
      const owner = ownerOf(item, options);
      return owner === null ? [] : [owner];
    });
  return {
    category,
    roots: owners.filter((owner) => !isKept(owner)).toSorted(bySize),
    kept: owners.filter((owner) => isKept(owner)).toSorted(bySize),
  };
};
