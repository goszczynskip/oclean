// A node may hang under whatever another driver's owner holds a path (`At`): resolved against the
// measurement's claims; a path nobody holds any more (`present: false`) makes it an orphan.
// Laws: tests/oracles/selection.oracle.test.ts (L2), tests/oracles/stops.oracle.test.ts (L1, L5)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { isAtOrUnder } from "../domain/paths.ts";
import {
  AbsolutePath,
  Bytes,
  EpochSeconds,
  NonNegativeInt,
  PrNumber,
} from "../domain/primitives.ts";
import { NodeId } from "./ids.ts";

// Draft: open, and marked a draft on the code host.
export const PrState = Schema.Literals(["Open", "Draft", "Merged", "Closed"]);
export type PrState = typeof PrState.Type;

export const PullRequestLink = Schema.Struct({
  number: PrNumber,
  state: PrState,
  url: Schema.String,
});
export type PullRequestLink = typeof PullRequestLink.Type;

// How many paths git lists as uncommitted or untracked.
const ChangeCount = NonNegativeInt;

// A container engine's image, as `docker system df -v` lists it: `containers`
// is how many containers (running or stopped) use it, `usedBy` their names.
export const ImageFacts = Schema.TaggedStruct("Image", {
  id: Schema.String,
  repository: Schema.String,
  tag: Schema.String,
  bytes: Bytes,
  created: Schema.NullOr(EpochSeconds),
  containers: Schema.Int,
  usedBy: Schema.Array(Schema.String),
});

// A container that is not running (exited, created, dead): `bytes` is its
// writable layer, what removing it loses.
export const ContainerFacts = Schema.TaggedStruct("Container", {
  id: Schema.String,
  name: Schema.String,
  image: Schema.String,
  state: Schema.String,
  status: Schema.String,
  bytes: Bytes,
  created: Schema.NullOr(EpochSeconds),
});

// A named volume and the containers that mount it, each running or not.
export const VolumeFacts = Schema.TaggedStruct("Volume", {
  name: Schema.String,
  bytes: Schema.NullOr(Bytes),
  usedBy: Schema.Array(Schema.Struct({ name: Schema.String, running: Schema.Boolean })),
});

// What the engine's builder keeps; `idle`: records no build uses now.
export const BuildCacheFacts = Schema.TaggedStruct("BuildCache", {
  bytes: Bytes,
  records: Schema.Int,
  idle: Schema.Int,
});

// Images no tag points to and no container uses, as one node.
export const DanglingFacts = Schema.TaggedStruct("DanglingImages", {
  count: Schema.Int,
  bytes: Bytes,
});

// What a node is, with the facts that belong to it (stored once, with it).
export const NodeFacts = Schema.Union([
  Schema.TaggedStruct("Repo", {}),
  // A working tree; the main checkout is one too. `dirty`: how many paths
  // are uncommitted or untracked; null when git was not asked.
  Schema.TaggedStruct("Worktree", {
    path: AbsolutePath,
    main: Schema.Boolean,
    branch: Schema.NullOr(Schema.String),
    dirty: Schema.NullOr(ChangeCount),
  }),
  // A worktree's installed dependencies made by one tool (pnpm, uv, …).
  Schema.TaggedStruct("Dependencies", { tool: Schema.String }),
  Schema.TaggedStruct("BuildArtifacts", {}),
  // Ignored by git, no rule naming it.
  Schema.TaggedStruct("Ignored", {}),
  // `pushed`: its upstream has its head (or more).
  Schema.TaggedStruct("Branch", {
    name: Schema.String,
    pr: Schema.NullOr(PullRequestLink),
    upstream: Schema.NullOr(Schema.String),
    pushed: Schema.Boolean,
  }),
  Schema.TaggedStruct("RemoteBranch", { remote: Schema.String, name: Schema.String }),
  // A part of another driver's owner, by its own kind ("Session").
  Schema.TaggedStruct("Part", { kind: Schema.String }),
  ImageFacts,
  ContainerFacts,
  VolumeFacts,
  BuildCacheFacts,
  DanglingFacts,
]);
export type NodeFacts = typeof NodeFacts.Type;
export type NodeKind = NodeFacts["_tag"];

// Kinds that are not on this disk: removing a local layer never removes them.
const REMOTE: ReadonlySet<NodeKind> = new Set(["RemoteBranch"]);

export const NodeParent = Schema.Union([
  Schema.TaggedStruct("Node", { id: NodeId }),
  Schema.TaggedStruct("At", { path: AbsolutePath, present: Schema.Boolean }),
]);
export type NodeParent = typeof NodeParent.Type;

export const OwnerNode = Schema.Struct({
  id: NodeId,
  // Null: right under its owner.
  parent: Schema.NullOr(NodeParent),
  label: Schema.String,
  facts: NodeFacts,
});
export type OwnerNode = typeof OwnerNode.Type;

// Where an action acts in its owner's graph: its node, and whether it removes
// that node with everything below it.
export const NodeAt = Schema.Struct({ id: NodeId, whole: Schema.Boolean });
export type NodeAt = typeof NodeAt.Type;

// A node as placement reads it: its id, its parent, its kind (as the views
// carry them, too).
export interface Linked {
  readonly id: string;
  readonly parent: { readonly _tag: "Node"; readonly id: string } | { readonly _tag: "At" } | null;
}

export interface LinkedKind extends Linked {
  readonly facts: { readonly _tag: string };
}

const parentId = (node: Pick<Linked, "parent">) =>
  node.parent?._tag === "Node" ? node.parent.id : null;

const underOwner = (node: OwnerNode): OwnerNode => ({ ...node, parent: null });

// The nodes as the engine accepts them: the first of each id; a parent that
// is not there, or that would close a loop, becomes the owner.
export const settleNodes = (given: ReadonlyArray<OwnerNode>): ReadonlyArray<OwnerNode> => {
  const byId = new Map<string, OwnerNode>();
  for (const node of given) if (!byId.has(node.id)) byId.set(node.id, node);
  const loops = (node: OwnerNode) => {
    const seen = new Set<string>([node.id]);
    for (let at = parentId(node); at !== null; at = parentId(byId.get(at) ?? { parent: null })) {
      if (seen.has(at) || !byId.has(at)) return true;
      seen.add(at);
    }
    return false;
  };
  return [...byId.values()].map((node) => (loops(node) ? underOwner(node) : node));
};

// Each node's ancestors within its owner, nearest first.
export const ancestorsOf = (
  nodes: ReadonlyArray<Linked>,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return new Map(
    nodes.map((node) => {
      const found: Array<string> = [];
      for (let at = parentId(node); at !== null && !found.includes(at);) {
        found.push(at);
        const next = byId.get(at);
        at = next === undefined ? null : parentId(next);
      }
      return [node.id, found];
    }),
  );
};

const remoteIds = (nodes: ReadonlyArray<LinkedKind>) =>
  new Set(nodes.filter((node) => REMOTE.has(node.facts._tag as NodeKind)).map((node) => node.id));

// An action as placement reads it (a node's id as the views carry it, too).
export interface Placed {
  readonly id: string;
  readonly node?: { readonly id: string; readonly whole: boolean } | null | undefined;
}

// For each action, the actions that remove a node above its own on this disk
// (the parent actions that subsume it). Actions without a node stand alone.
export const subsumersOf = (
  actions: ReadonlyArray<Placed>,
  nodes: ReadonlyArray<LinkedKind>,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const ancestors = ancestorsOf(nodes);
  const remote = remoteIds(nodes);
  const wholeAt = Map.groupBy(
    actions.filter((action) => action.node?.whole === true),
    (action) => action.node?.id ?? "",
  );
  return new Map(
    actions.map((action) => {
      const at = action.node?.id;
      if (at === undefined) return [action.id, []];
      const path = [at, ...(ancestors.get(at) ?? [])];
      // Below a remote node (or at one), nothing local reaches it.
      const cut = path.findIndex((id) => remote.has(id));
      const above = (cut === -1 ? path : []).slice(1);
      const by = above.flatMap((id) => (wholeAt.get(id) ?? []).map((one) => one.id));
      return [action.id, by];
    }),
  );
};

// What a choice of actions frees together: each chosen action's bytes,
// unless a chosen action above it removes it anyway.
export const freedTogether = (
  chosen: ReadonlyArray<Placed & { readonly frees: number }>,
  nodes: ReadonlyArray<LinkedKind>,
): number => {
  const subsumers = subsumersOf(chosen, nodes);
  return chosen
    .filter((action) => (subsumers.get(action.id) ?? []).length === 0)
    .reduce((total, action) => total + action.frees, 0);
};

// A node's bytes: its claims' and its descendants'.
export const subtreeBytes = (
  nodes: ReadonlyArray<Pick<OwnerNode, "id" | "parent">>,
  claims: ReadonlyArray<{ readonly node: string | null; readonly bytes: number }>,
): ReadonlyMap<string, number> => {
  const ancestors = ancestorsOf(nodes);
  const totals = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  for (const claim of claims) {
    if (claim.node === null || !totals.has(claim.node)) continue;
    for (const id of [claim.node, ...(ancestors.get(claim.node) ?? [])]) {
      totals.set(id, (totals.get(id) ?? 0) + claim.bytes);
    }
  }
  return totals;
};

// The deepest claim at or above `path` among a measurement's claims, of any
// owner but the residual: what an `At` parent hangs under; null for none.
export const holderOf = <C extends { readonly path: string; readonly driver: string }>(
  claims: ReadonlyArray<C>,
  path: string,
  residual: string,
): C | null =>
  claims
    .filter((claim) => claim.driver !== residual)
    .filter((claim) => isAtOrUnder(path, claim.path))
    .toSorted((a, b) => b.path.length - a.path.length)[0] ?? null;
