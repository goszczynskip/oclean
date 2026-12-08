// A stopped instance has no listing: its deletion sits whole on the instance node and takes what is
// placed at no node with it.
import { Effect } from "effect";
import type { ActionProposal } from "../../action.ts";
import type { DriverEnv, OwnedView, OwnerGraph, SurveyContext } from "../../driver.ts";
import type { NodeAt, OwnerNode } from "../../graph.ts";
import { NodeId } from "../../ids.ts";
import type { Detail } from "./detail.ts";
import { DeleteInstance } from "./deeper.ts";
import type { Instance } from "./instances.ts";
import { itemProposals, RemoveContainer, RemoveImage, RemoveVolume } from "./items.ts";
import { offered, PRUNE_KINDS, Volumes } from "./proposals.ts";

export const Nodes = {
  context: (name: string) => NodeId.make(`context:${name}`),
  instance: NodeId.make("instance"),
  images: NodeId.make("images"),
  dangling: NodeId.make("images:dangling"),
  image: (id: string) => NodeId.make(`image:${id}`),
  containers: NodeId.make("containers"),
  container: (id: string) => NodeId.make(`container:${id}`),
  volumes: NodeId.make("volumes"),
  volume: (name: string) => NodeId.make(`volume:${name}`),
  buildCache: NodeId.make("buildcache"),
};

const under = (parent: NodeId) => ({ _tag: "Node", id: parent }) as const;

const leaf = (id: NodeId, parent: NodeId, label: string, facts: OwnerNode["facts"]): OwnerNode => ({
  id,
  parent: under(parent),
  label,
  facts,
});

const imageNodes = (detail: Detail): ReadonlyArray<OwnerNode> => [
  leaf(Nodes.images, Nodes.images, "Images", { _tag: "Part", kind: "Images" }),
  ...(detail.dangling.count === 0
    ? []
    : [
        leaf(Nodes.dangling, Nodes.images, `<none>:<none> × ${detail.dangling.count}`, {
          _tag: "DanglingImages",
          ...detail.dangling,
        }),
      ]),
  ...detail.images.map((image) =>
    leaf(Nodes.image(image.id), Nodes.images, `${image.repository}:${image.tag}`, {
      _tag: "Image",
      ...image,
    }),
  ),
];

const containerNodes = (detail: Detail): ReadonlyArray<OwnerNode> =>
  detail.containers.length === 0
    ? []
    : [
        leaf(Nodes.containers, Nodes.containers, "Containers (stopped)", {
          _tag: "Part",
          kind: "Containers",
        }),
        ...detail.containers.map((container) =>
          leaf(Nodes.container(container.id), Nodes.containers, container.name, {
            _tag: "Container",
            ...container,
          }),
        ),
      ];

const volumeNodes = (detail: Detail): ReadonlyArray<OwnerNode> =>
  detail.volumes.length === 0
    ? []
    : [
        leaf(Nodes.volumes, Nodes.volumes, "Volumes", { _tag: "Part", kind: "Volumes" }),
        ...detail.volumes.map((volume) =>
          leaf(Nodes.volume(volume.name), Nodes.volumes, volume.name, {
            _tag: "Volume",
            ...volume,
          }),
        ),
      ];

// The layers hang under the context; every leaf under its layer.
export const engineNodes = (context: string, detail: Detail): ReadonlyArray<OwnerNode> => {
  const top = Nodes.context(context);
  const layers = new Set<string>([Nodes.images, Nodes.containers, Nodes.volumes]);
  const all = [
    ...imageNodes(detail),
    ...containerNodes(detail),
    ...volumeNodes(detail),
    leaf(Nodes.buildCache, top, "Build cache", { _tag: "BuildCache", ...detail.buildCache }),
  ];
  const placed = all.map((node) =>
    layers.has(node.id) ? Object.assign({}, node, { parent: under(top) }) : node,
  );
  return [
    {
      id: top,
      parent: null,
      label: `context ${context}`,
      facts: { _tag: "Part", kind: "Context" },
    },
    ...placed,
  ];
};

const ITEM_NODE: ReadonlyArray<readonly [string, string]> = [
  [RemoveImage, "image:"],
  [RemoveContainer, "container:"],
  [RemoveVolume, "volume:"],
];

// The node a proposal acts on; null for one at none. `top`: the instance's.
const nodeOf = (proposal: ActionProposal, top: NodeId): NodeAt | null => {
  if (proposal.kind === DeleteInstance) return { id: top, whole: true };
  if (proposal.kind === PRUNE_KINDS.DanglingImages) return { id: Nodes.dangling, whole: true };
  if (proposal.kind === PRUNE_KINDS.UnusedImages) return { id: Nodes.images, whole: false };
  if (proposal.kind === PRUNE_KINDS.BuildCache) return { id: Nodes.buildCache, whole: false };
  if (proposal.kind === Volumes) return { id: Nodes.volumes, whole: false };
  const item = ITEM_NODE.find(([kind]) => kind === proposal.kind);
  const detail = proposal.id.slice(proposal.id.indexOf("#") + 1);
  return item === undefined ? null : { id: NodeId.make(detail), whole: true };
};

const placed = (nodes: ReadonlyArray<OwnerNode>, proposals: ReadonlyArray<ActionProposal>) => {
  const known = new Set(nodes.map((node) => node.id as string));
  const top = nodes.find((node) => node.parent === null)?.id ?? Nodes.instance;
  return proposals.map((proposal) => {
    const at = nodeOf(proposal, top);
    return at !== null && known.has(at.id) ? { ...proposal, node: at } : proposal;
  });
};

// A stopped instance: itself, the one node its deletion removes whole.
const stoppedGraph = (instance: Instance, proposals: ReadonlyArray<ActionProposal>): OwnerGraph => {
  if (!proposals.some((one) => one.kind === DeleteInstance)) return { nodes: [], proposals };
  const nodes: ReadonlyArray<OwnerNode> = [
    {
      id: Nodes.instance,
      parent: null,
      label: instance.owner.label,
      facts: { _tag: "Part", kind: "Context" },
    },
  ];
  return { nodes, proposals: placed(nodes, proposals) };
};

export const dockerGraph = (
  owned: OwnedView,
  context: SurveyContext,
): Effect.Effect<OwnerGraph, never, DriverEnv> =>
  Effect.map(offered(owned, context), (made): OwnerGraph => {
    const detail = made.usage?.detail ?? null;
    const name = made.instance?.context ?? null;
    const target = made.instance?.paths[0];
    if (made.instance === null || target === undefined) {
      return { nodes: [], proposals: made.proposals };
    }
    if (detail === null || name === null) return stoppedGraph(made.instance, made.proposals);
    const nodes = engineNodes(name, detail);
    const items = itemProposals(made.instance, target, detail);
    return { nodes, proposals: placed(nodes, [...made.proposals, ...items]) };
  });
