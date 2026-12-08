// The selection oracle's driver: a measurement's owners as the server views
// them (itemViews) and the Disk panel builds them (categoryTree), and the
// panel's clicks made on them as the rows allow (TreeRow's disabled rules),
// recording what the panel shows and sends, and what the server makes of it.
import { Schema } from "effect";
import { ItemView } from "../../../src/domain/measureItem.ts";
import { resolveSelection } from "../../../src/engine/selection.ts";
import { itemViews } from "../../../src/workflows/itemViews.ts";
import { MeasureItem } from "../../../plugin/src/rpc.ts";
import { categoryTree } from "../../../plugin/src/gui/disk/tree/build.ts";
import {
  bottomBarOf,
  categoryCould,
  categoryKnown,
  chosenOf,
  nodeFigure,
} from "../../../plugin/src/gui/disk/tree/figures.ts";
import {
  canPutIn,
  coveredBy,
  EMPTY_PICK,
  ownerMode,
  type Pick,
  scopeWholeOf,
  setStop,
  stopOf,
  stopUsable,
} from "../../../plugin/src/gui/disk/tree/pick.ts";
import { applyPreset, presetOf, presetsOf } from "../../../plugin/src/gui/disk/tree/presets.ts";
import { groupTip } from "../../../plugin/src/gui/disk/tree/tips.ts";
import {
  categoryState,
  dropLeaves,
  nodeState,
  setWorktreeStop,
  toggleCategory,
  toggleNode,
  worktreeStopOf,
} from "../../../plugin/src/gui/disk/tree/ticks.ts";
import {
  type CategoryTree,
  type Group,
  leavesOf,
  type StopDef,
  shownChildren,
  type TreeNode,
  wholeOf,
} from "../../../plugin/src/gui/disk/tree/types.ts";
import type { GroupRow, Op, ServerStop } from "./panelModel.ts";
import type { SpecOwner } from "./owners.ts";
import { chooseablesOf, storedOf } from "./stored.ts";

// A click, by kind; `a` picks the row or owner, `b` the stop. A fixed history
// names its row (`target`: an owner key, a leaf id or a group id).
export interface Click {
  readonly k: "stop" | "tick" | "cat" | "wt" | "ignore" | "preset";
  readonly a: number;
  readonly b: number;
  readonly target?: string | undefined;
}

// A history resolved: the owners its drafts describe, and its clicks.
export interface Plan {
  readonly owners: ReadonlyArray<SpecOwner>;
  readonly clicks: ReadonlyArray<Click>;
}

type Observe = (checkpoint: string, value: unknown) => void;

interface Row {
  readonly node: TreeNode;
  readonly root: TreeNode;
  readonly owner: string;
}

const sorted = (ids: Iterable<string>) => [...ids].toSorted();

const ownerOfLeaf = (owners: ReadonlyArray<SpecOwner>, id: string) =>
  owners.find((one) => one.actions.some((action) => action.id === id))?.key ?? "";

const ownerKeyOf = (owners: ReadonlyArray<SpecOwner>, root: TreeNode) =>
  root._tag === "Group" ? root.id : ownerOfLeaf(owners, root.id);

export const rowOf = (group: Group): GroupRow => ({
  leaves: leavesOf(group).map((one) => one.id),
  wholes: leavesOf(group)
    .filter((one) => one.whole)
    .map((one) => one.id),
  rides: leavesOf(group)
    .filter((one) => one.rides)
    .map((one) => one.id),
  whole: wholeOf(group)?.id ?? null,
  layer: group.role === "Layer",
});

const serverStops = (stops: MeasureItem["stops"]): ReadonlyArray<ServerStop> =>
  (stops ?? []).map((stop) => ({
    id: stop.id,
    actions: stop.actions,
    whole: stop.whole,
    frees: stop.frees,
    complete: stop.freesComplete,
    blocked: stop.blocked,
  }));

interface World {
  readonly owners: ReadonlyArray<SpecOwner>;
  // What the server made of the measurement, and what the panel read of it.
  readonly server: ReadonlyArray<MeasureItem>;
  readonly views: ReadonlyArray<MeasureItem>;
  readonly trees: ReadonlyArray<CategoryTree>;
  readonly rows: ReadonlyArray<Row>;
}

const visible = (owners: ReadonlyArray<SpecOwner>, root: TreeNode): ReadonlyArray<Row> => {
  const owner = ownerKeyOf(owners, root);
  const walk = (node: TreeNode): ReadonlyArray<Row> => [
    { node, root, owner },
    ...(node._tag === "Group" ? shownChildren(node).flatMap((child) => walk(child)) : []),
  ];
  return walk(root);
};

// The items as the CLI prints them and the panel decodes them.
const overTheWire = (items: ReadonlyArray<ItemView>): ReadonlyArray<MeasureItem> => {
  const printed = JSON.stringify(Schema.encodeSync(Schema.Array(ItemView))(items));
  return Schema.decodeUnknownSync(Schema.Array(MeasureItem))(JSON.parse(printed));
};

export const worldOf = (owners: ReadonlyArray<SpecOwner>): World => {
  const made = itemViews(storedOf(owners) as never, { kept: () => null, keepable: () => false });
  const server = made as unknown as ReadonlyArray<MeasureItem>;
  const views = overTheWire(made);
  const categories = [...new Set(owners.map((one) => one.category))];
  const trees = categories.map((category) =>
    categoryTree(category as MeasureItem["category"], views, {
      now: 0,
      tools: [],
      keptOf: (item) => item.kept,
    }),
  );
  const rows = trees.flatMap((tree) => tree.roots.flatMap((root) => visible(owners, root)));
  return { owners, server, views, trees, rows };
};

// A stop as the panel shows it.
const panelStop = (stop: StopDef) => ({
  id: stop.id,
  label: stop.label,
  actions: sorted(stop.actions),
  whole: stop.whole,
  destructive: stop.destructive,
  frees: stop.frees,
  complete: stop.complete,
  blocked: stop.blocked,
});

const describeOwners = (world: World) =>
  world.trees.flatMap((tree) =>
    tree.roots.map((root) => {
      const key = ownerKeyOf(world.owners, root);
      const view = world.server.find((one) => one.key === key);
      return {
        key,
        stops: serverStops(view?.stops),
        words: (view?.stops ?? []).map((stop) => [stop.label, stop.destructive]),
        panel: root._tag === "Group" ? root.stops.map((stop) => panelStop(stop)) : [],
        // Which of its segments cannot be picked, and what its "?" says.
        disabled: root._tag === "Group" ? root.stops.map((_, at) => !stopUsable(root, at)) : [],
        tip: root._tag === "Group" ? groupTip(root) : [],
        standalone: root._tag === "Leaf",
        row:
          root._tag === "Group"
            ? rowOf(root)
            : { leaves: [root.id], wholes: [], rides: [], whole: null, layer: false },
      };
    }),
  );

// ---- one click ------------------------------------------------------------------------

interface Made {
  readonly op: Op;
  readonly enabled: boolean;
  readonly next: Pick;
}

const pickRow = (rows: ReadonlyArray<Row>, click: Click) =>
  rows.find((row) => row.node.id === click.target) ?? rows[click.a % Math.max(1, rows.length)];

const groupCovered = (pick: Pick, row: Row) => {
  const whole = scopeWholeOf(pick, row.root, row.node);
  return whole !== null && pick.sel.has(whole.id);
};

const tick = (world: World, pick: Pick, click: Click): Made | null => {
  const row = pickRow(world.rows, click);
  if (row === undefined) return null;
  const { node, root, owner } = row;
  const next = toggleNode(pick, node, root);
  if (node === root) {
    const idle = nodeState(pick, root, root) === "none" && !canPutIn(root);
    return { op: { k: "root", owner }, enabled: !idle, next };
  }
  if (node._tag === "Leaf") {
    const enabled = coveredBy(pick, node) === null;
    return { op: { k: "leaf", owner, leaf: node.id }, enabled, next };
  }
  return { op: { k: "group", owner, group: rowOf(node) }, enabled: !groupCovered(pick, row), next };
};

const stopClick = (world: World, pick: Pick, click: Click): Made | null => {
  const roots = world.rows.filter(
    (row) => row.node === row.root && row.node._tag === "Group" && row.node.stops.length > 0,
  );
  const row =
    roots.find((one) => one.owner === click.target) ?? roots[click.a % Math.max(1, roots.length)];
  if (row === undefined || row.node._tag !== "Group") return null;
  const at = click.b % row.node.stops.length;
  return {
    op: { k: "stop", owner: row.owner, at },
    enabled: stopUsable(row.node, at),
    next: setStop(pick, row.node, at),
  };
};

// The stops the server sent for the worktree's node.
const serverNodeStops = (world: World, row: Row) => {
  const owner = world.server.find((one) => one.key === row.owner);
  const nodeId = row.node.id.slice(row.owner.length + 1);
  return owner?.nodes?.find((one) => one.id === nodeId)?.stops ?? [];
};

const nodeStops = (world: World, row: Row) => serverStops(serverNodeStops(world, row));

const worktreeClick = (world: World, pick: Pick, click: Click): Made | null => {
  const worktrees = world.rows.filter(
    (row) => row.node._tag === "Group" && row.node.role === "Worktree" && row.node.stops.length > 0,
  );
  const row = pickRow(worktrees, click);
  if (row === undefined || row.node._tag !== "Group") return null;
  const at = click.b % row.node.stops.length;
  const op: Op = {
    k: "wt",
    owner: row.owner,
    group: rowOf(row.node),
    stops: nodeStops(world, row),
    at,
  };
  return { op, enabled: !groupCovered(pick, row), next: setWorktreeStop(pick, row.node, at) };
};

const categoryClick = (world: World, pick: Pick, click: Click): Made | null => {
  const tree = world.trees[click.a % world.trees.length];
  if (tree === undefined) return null;
  const owners = tree.roots.map((root) => ownerKeyOf(world.owners, root));
  return { op: { k: "cat", owners }, enabled: true, next: toggleCategory(pick, tree) };
};

// A depth picked on a category's row: for every owner in it.
const presetClick = (world: World, pick: Pick, click: Click): Made | null => {
  const tree = world.trees[click.a % world.trees.length];
  if (tree === undefined) return null;
  const presets = presetsOf(tree);
  const position = presets[click.b % presets.length]?.id ?? "None";
  const owners = tree.roots.map((root) => ownerKeyOf(world.owners, root));
  return {
    op: { k: "preset", owners, position },
    enabled: true,
    next: applyPreset(pick, tree, position),
  };
};

const ignoreClick = (world: World, pick: Pick, click: Click): Made | null => {
  const row = pickRow(
    world.rows.filter((one) => one.node === one.root),
    click,
  );
  if (row === undefined) return null;
  const next = dropLeaves(pick, leavesOf(row.root));
  return { op: { k: "ignore", owner: row.owner }, enabled: true, next };
};

const CLICKS: Record<Click["k"], (world: World, pick: Pick, click: Click) => Made | null> = {
  tick,
  stop: stopClick,
  wt: worktreeClick,
  cat: categoryClick,
  ignore: ignoreClick,
  preset: presetClick,
};

// ---- what the panel shows and sends ---------------------------------------------------

const atStops = (world: World, pick: Pick, sent: ReadonlyArray<string>) =>
  world.trees.flatMap((tree) =>
    tree.roots.flatMap((root) => {
      if (root._tag !== "Group" || ownerMode(pick, root) !== "stop") return [];
      const mine = new Set(leavesOf(root).map((one) => one.id));
      const stop = root.stops[stopOf(pick, root)];
      const server =
        stop === undefined
          ? null
          : resolveSelection([{ owner: root.id, stop: stop.id }], chooseablesOf(world.owners));
      return [
        {
          owner: root.id,
          gui: sorted(sent.filter((id) => mine.has(id))),
          server: server?._tag === "Actions" ? sorted(server.ids) : null,
        },
      ];
    }),
  );

// Each layer's or worktree's row checkbox.
const groupTicks = (world: World, pick: Pick) =>
  world.rows.flatMap((row) =>
    row.node._tag === "Group" && row.node !== row.root
      ? [{ owner: row.owner, group: rowOf(row.node), tick: nodeState(pick, row.node, row.root) }]
      : [],
  );

// The label of each leaf's row, its owner, and whether it stands as its
// owner's one row.
const rowLabels = (world: World) =>
  new Map(
    world.trees.flatMap((tree) =>
      tree.roots.flatMap((root) =>
        leavesOf(root).map(
          (leaf) =>
            [
              leaf.id,
              { row: leaf.label, owner: ownerOfLeaf(world.owners, leaf.id), alone: leaf === root },
            ] as const,
        ),
      ),
    ),
  );

export const shown = (world: World, pick: Pick) => {
  const chosen = chosenOf(pick, world.trees);
  const labels = rowLabels(world);
  const sent = chosen.map((one) => one.id);
  const server = resolveSelection(sent, chooseablesOf(world.owners));
  const bar = bottomBarOf(pick, world.trees);
  const roots = world.trees.flatMap((tree) => tree.roots);
  return {
    sel: sorted(pick.sel),
    sent,
    server: server._tag === "Actions" ? server.ids : server.reason,
    x: chosen.reduce((total, one) => total + one.frees, 0),
    xAtLeast: chosen.some((one) => !one.known),
    y: world.trees.reduce((total, tree) => total + categoryCould(tree), 0),
    yAtLeast: !world.trees.every((tree) => categoryKnown(tree)),
    button: bar.button,
    clean: bar.enabled,
    hint: bar.hint,
    forGood: bar.forGood,
    picked: bar.picked,
    modes: roots.flatMap((root) =>
      root._tag === "Group" && root.stops.length > 0 ? [[root.id, ownerMode(pick, root)]] : [],
    ),
    rootTicks: roots.map((root) => [ownerKeyOf(world.owners, root), nodeState(pick, root, root)]),
    categoryTicks: world.trees.map((tree) => categoryState(pick, tree)),
    presets: world.trees.map((tree) => ({
      positions: presetsOf(tree).map((one) => [one.id, one.label] as const),
      lit: presetOf(pick, tree),
    })),
    groupTicks: groupTicks(world, pick),
    // What the confirm ask lists, with what each row and its owner are called.
    listed: chosen.map((one) => ({ label: one.label, of: labels.get(one.id) ?? null })),
    worktrees: world.rows.flatMap((row) =>
      row.node._tag === "Group" && row.node.role === "Worktree" && row.node.stops.length > 0
        ? [
            {
              row: rowOf(row.node),
              lit: worktreeStopOf(pick, row.node),
              stops: nodeStops(world, row),
              panel: row.node.stops.map((stop) => panelStop(stop)),
              words: serverNodeStops(world, row).map((stop) => [stop.label, stop.destructive]),
            },
          ]
        : [],
    ),
    atStop: atStops(world, pick, sent),
    figures: world.rows.map((row) => ({
      node: row.node.id,
      owner: row.owner,
      kind: row.node === row.root ? "root" : row.node._tag === "Leaf" ? "leaf" : "group",
      group: row.node._tag === "Group" ? rowOf(row.node) : null,
      figure: nodeFigure(pick, row.root, row.node),
    })),
  };
};

export const drive = (history: Plan, observe: Observe) => {
  const world = worldOf(history.owners);
  observe("owners", describeOwners(world));
  observe("reading", bottomBarOf(EMPTY_PICK, null));
  observe("state", shown(world, EMPTY_PICK));
  let pick = EMPTY_PICK;
  for (const click of history.clicks) {
    const made = CLICKS[click.k](world, pick, click);
    if (made === null) continue;
    observe("op", { op: made.op, enabled: made.enabled });
    if (made.enabled) pick = made.next;
    observe("state", shown(world, pick));
  }
};
