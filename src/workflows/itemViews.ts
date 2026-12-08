import type { BranchLocation, ItemNodeView, ItemView, StoredItems } from "../domain/measureItem.ts";
import type { ItemKept } from "../domain/measureItem.ts";

// How the owner keeps each item now, by item key: whether it is kept (engine/kept.ts), and whether
// its driver's keep list could name it.
export interface Keeping {
  readonly kept: (key: string) => ItemKept | null;
  readonly keepable: (key: string) => boolean;
}
import { itemActionOf } from "../domain/ownerAction.ts";
import { keptByRunning } from "../engine/kept.ts";
import { measuredStopAction, type OwnerStops, stopsOf } from "../engine/stops.ts";

type StoredNode = StoredItems["nodes"][number];
type StoredAction = StoredItems["actions"][number];

// A branch with a remote branch under it is here and on its remote.
const locationOf = (node: StoredNode, nodes: ReadonlyArray<StoredNode>): BranchLocation | null => {
  if (node.facts._tag === "RemoteBranch") {
    const parent = nodes.find((one) => node.parent?._tag === "Node" && one.id === node.parent.id);
    return parent?.facts._tag === "Branch" ? null : "remote";
  }
  if (node.facts._tag !== "Branch") return null;
  const remote = nodes.some(
    (one) =>
      one.facts._tag === "RemoteBranch" && one.parent?._tag === "Node" && one.parent.id === node.id,
  );
  return remote ? "both" : "local";
};

const nodeViews = (
  nodes: ReadonlyArray<StoredNode>,
  stops: OwnerStops["nodes"],
): ReadonlyArray<ItemNodeView> =>
  nodes.map((stored) => {
    const { owner: _owner, ...node } = stored;
    const own = stops.find((one) => one.node === node.id)?.stops;
    return Object.assign(
      { ...node, location: locationOf(stored, nodes) },
      own === undefined ? {} : { stops: own },
    );
  });

const driverOf = (itemKey: string) => itemKey.slice(0, itemKey.indexOf("/"));

const stopsView = (
  itemKey: string,
  actions: ReadonlyArray<StoredAction>,
  nodes: ReadonlyArray<StoredNode>,
) =>
  stopsOf(
    driverOf(itemKey),
    actions.map(({ owner: _owner, ...action }) => measuredStopAction(action)),
    nodes,
  );

const claimViews = (claims: ReadonlyArray<StoredItems["claims"][number]>) =>
  claims.map(({ owner: _owner, ...claim }) => claim);

export const itemViews = (stored: StoredItems, keeping: Keeping): ReadonlyArray<ItemView> => {
  const claimsOf = Map.groupBy(stored.claims, (claim) => claim.owner);
  const actionsOf = Map.groupBy(stored.actions, (action) => action.owner);
  const nodesOf = Map.groupBy(stored.nodes, (node) => node.owner);
  return stored.items.map((item): ItemView => {
    const claims = claimsOf.get(item.key);
    const actions = actionsOf.get(item.key);
    const nodes = nodesOf.get(item.key);
    const engine = claims !== undefined || actions !== undefined;
    const stops = stopsView(item.key, actions ?? [], nodes ?? []);
    return Object.assign(
      {
        kept: keeping.kept(item.key) ?? (engine ? keptByRunning(stops.stops) : null),
        keepable: keeping.keepable(item.key),
      },
      item,
      claims === undefined ? {} : { claims: claimViews(claims) },
      actions === undefined
        ? {}
        : { actions: actions.map(({ owner: _owner, ...action }) => itemActionOf(action)) },
      nodes === undefined ? {} : { nodes: nodeViews(nodes, stops.nodes) },
      engine ? { stops: stops.stops } : {},
    );
  });
};
