// Whole removals take actions as a run settles them (src/engine/selection.ts, src/engine/graph.ts
// subsumersOf).
// Laws: tests/oracles/selection.oracle.test.ts (L2)
import type { ItemNode, NodeFacts, Stop } from "../../../rpc.ts";
import { subsumersOf } from "../../../wire.ts";
import type { ItemAction, MeasureItem } from "../../../rpc.ts";

export const parentId = (node: Pick<ItemNode, "parent">) =>
  node.parent?._tag === "Node" ? node.parent.id : null;

export const runnable = (item: MeasureItem): ReadonlyArray<ItemAction> =>
  (item.actions ?? []).filter((action) => action.effect !== "ReportOnly");

// Each node's bytes: its claims' and its descendants' in the graph; a claim
// of no node counts at `unplaced` when given.
export const subtreeBytes = (
  item: MeasureItem,
  nodes: ReadonlyArray<ItemNode>,
  unplaced: string | null,
): ReadonlyMap<string, number> => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const totals = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  for (const claim of item.claims ?? []) {
    for (let at = claim.node ?? unplaced; at !== null && totals.has(at);) {
      totals.set(at, (totals.get(at) ?? 0) + claim.bytes);
      const next = byId.get(at);
      at = next === undefined ? null : parentId(next);
    }
  }
  return totals;
};

// Where each node shows: a branch under the worktree that has it checked out.
export const shownUnderOf = (
  nodes: ReadonlyArray<ItemNode>,
): ReadonlyMap<string, string | null> => {
  const checkedOut = new Map(
    nodes.flatMap((node) =>
      node.facts._tag === "Worktree" && node.facts.branch !== null
        ? [[node.facts.branch, node.id] as const]
        : [],
    ),
  );
  return new Map(
    nodes.map((node) => {
      const at = node.facts._tag === "Branch" ? checkedOut.get(node.facts.name) : undefined;
      return [node.id, at ?? parentId(node)] as const;
    }),
  );
};

const ORDER: Record<NodeFacts["_tag"], number> = {
  Repo: 0,
  Worktree: 1,
  Dependencies: 2,
  BuildArtifacts: 3,
  Ignored: 4,
  Part: 5,
  Branch: 6,
  RemoteBranch: 7,
  Image: 8,
  Container: 9,
  Volume: 10,
  BuildCache: 11,
  DanglingImages: 12,
};

const rank = (node: ItemNode) => ORDER[node.facts._tag] ?? ORDER.Part;

const mainRank = (node: ItemNode) => (node.facts._tag === "Worktree" && node.facts.main ? 0 : 1);

export const bySiblingOrder = (a: ItemNode, b: ItemNode) =>
  rank(a) - rank(b) || mainRank(a) - mainRank(b) || a.label.localeCompare(b.label);

export const isBranch = (node: ItemNode) =>
  node.facts._tag === "Branch" || node.facts._tag === "RemoteBranch";

// The owner's own whole removal: its Whole stop's action.
const ownRemovalOf = (stops: ReadonlyArray<Stop>): string | null =>
  stops.find((stop) => stop.id === "Whole")?.wholeAction ?? null;

// For each action, the whole removals that take it (by action id).
export const takenByOf = (
  item: MeasureItem,
  nodes: ReadonlyArray<ItemNode>,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const actions = runnable(item);
  const above = subsumersOf(actions, nodes);
  const removal = ownRemovalOf(item.stops ?? []);
  const takers = (action: ItemAction): ReadonlyArray<string> => {
    const own = removal !== null && action.node === null && action.id !== removal;
    return [...(above.get(action.id) ?? []), ...(own ? [removal] : [])];
  };
  return new Map(actions.map((action) => [action.id, takers(action)]));
};

// For each action, the other way of the same item: a Deeper action and the
// Default it names, both ways.
export const partnersOf = (item: MeasureItem): ReadonlyMap<string, ReadonlyArray<string>> => {
  const actions = runnable(item);
  // Only a Deeper action names the Default it replaces (engine/modes.ts).
  const pairs = actions.flatMap((action) =>
    action.alternativeOf === null ? [] : [[action.id, action.alternativeOf] as const],
  );
  const partners = new Map<string, Array<string>>();
  const pair = (one: string, other: string) =>
    partners.set(one, [...(partners.get(one) ?? []), other]);
  for (const [deeper, base] of pairs) {
    pair(deeper, base);
    pair(base, deeper);
  }
  return partners;
};
