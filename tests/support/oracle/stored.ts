// The generated owners as production stores and reads them: the stored
// measurement itemViews reads, and what resolveSelection reads.
import type { Chooseable } from "../../../src/engine/selection.ts";
import type { SpecAction, SpecNode, SpecOwner } from "./owners.ts";

const storedAction = (owner: SpecOwner, one: SpecAction) => ({
  owner: owner.key,
  id: one.id,
  kind: one.kind,
  mode: one.alternativeOf === null ? "Default" : "Deeper",
  alternativeOf: one.alternativeOf,
  preselect: one.preselect,
  risk: one.lost ? "High" : "Low",
  regenerates: one.lost ? "Lost" : "Rebuilt",
  frees: one.frees,
  why: "w",
  details: null,
  effect: one.reportOnly ? "ReportOnly" : "Trash",
  hint: one.reason,
  open: null,
  node: one.node === null ? null : { id: one.node, whole: one.whole },
  due: one.due,
  facts: null,
  act: null,
});

const storedNode = (owner: SpecOwner, one: SpecNode) => ({
  owner: owner.key,
  id: one.id,
  parent: one.parent === null ? null : { _tag: "Node", id: one.parent },
  label: one.id,
  facts: one.facts,
  holder: null,
});

export const storedOf = (owners: ReadonlyArray<SpecOwner>) => ({
  snapshot: 1,
  takenAt: 0,
  items: owners.map((owner) => ({
    category: owner.category,
    key: owner.key,
    label: owner.key,
    path: null,
    bytes: 10_000,
    reclaimableBytes: 0,
    potentialBytes: 0,
    project: null,
    detail: null,
    lastUsed: null,
  })),
  claims: [],
  actions: owners.flatMap((owner) => owner.actions.map((one) => storedAction(owner, one))),
  nodes: owners.flatMap((owner) => owner.nodes.map((one) => storedNode(owner, one))),
});

// What resolveSelection reads of an owner (src/engine/selection.ts); the
// generated ids and facts are of the stored shapes, unbranded.
export const chooseablesOf = (owners: ReadonlyArray<SpecOwner>): ReadonlyArray<Chooseable> =>
  owners.map((owner) => ({
    key: owner.key,
    driver: owner.driver,
    actions: owner.actions.map((one) => ({
      id: one.id,
      kind: one.kind,
      mode: one.alternativeOf === null ? ("Default" as const) : ("Deeper" as const),
      alternativeOf: one.alternativeOf,
      preselect: one.preselect,
      safety: one.lost ? ("Destructive" as const) : ("Safe" as const),
      reportOnly: one.reportOnly,
      frees: one.frees,
      node: one.node === null ? null : { id: one.node, whole: one.whole },
      due: one.due,
      hint: one.reason,
    })),
    nodes: owner.nodes.map((one) => ({
      id: one.id,
      parent: one.parent === null ? null : { _tag: "Node" as const, id: one.parent },
      facts: one.facts,
    })),
  })) as unknown as ReadonlyArray<Chooseable>;
