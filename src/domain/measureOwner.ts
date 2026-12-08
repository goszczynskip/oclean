// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { OwnerNode } from "../engine/graph.ts";
import { ActionKind, DriverId, NodeId, OwnerKey } from "../engine/ids.ts";
import { Risk } from "../engine/action.ts";
import { OwnerAction } from "./ownerAction.ts";
import { measureItem, type MeasureItem } from "./measureItem.ts";
import { AbsolutePath, Bytes } from "./primitives.ts";
import { StepCategory } from "./step.ts";

export const OwnedClaim = Schema.Struct({
  path: AbsolutePath,
  // A part of the owner's footprint: "Cache", "Bundle", "Data", …
  facet: Schema.NullOr(Schema.String),
  // Its own bytes: nested claims of others taken out.
  bytes: Bytes,
  // Not read at all (no permission): its bytes are not known, never 0.
  unreadable: Schema.Boolean,
  // The node of its owner's graph it belongs to; null without a graph.
  node: Schema.NullOr(NodeId),
});
export type OwnedClaim = typeof OwnedClaim.Type;

export const MeasuredOwner = Schema.Struct({
  driver: DriverId,
  key: OwnerKey,
  label: Schema.String,
  category: StepCategory,
  claims: Schema.Array(OwnedClaim),
  // Some size was a lower bound or unreadable.
  complete: Schema.Boolean,
  // What the steps planned now would free of it, alternatives counted once.
  reclaimableBytes: Bytes,
  // What actions a config switch turns off would free besides.
  potentialBytes: Bytes,
  actions: Schema.Array(OwnerAction),
  // Its graph (engine/graph.ts): parents before children; empty without one.
  nodes: Schema.Array(OwnerNode),
});
export type MeasuredOwner = typeof MeasuredOwner.Type;

export const ConflictAction = Schema.Struct({
  kind: ActionKind,
  risk: Risk,
  // Null when only the tool knows.
  frees: Schema.NullOr(Bytes),
  why: Schema.String,
});
export type ConflictAction = typeof ConflictAction.Type;

export const ConflictCandidate = Schema.Struct({
  driver: DriverId,
  key: OwnerKey,
  label: Schema.String,
  actions: Schema.Array(ConflictAction),
});
export type ConflictCandidate = typeof ConflictCandidate.Type;

// "Needs your decision: which driver should handle this path". Until the
// owner decides (config.json `ownership`), its bytes stay with the residual.
export const MeasuredConflict = Schema.Struct({
  path: AbsolutePath,
  bytes: Schema.NullOr(Bytes),
  decided: Schema.NullOr(DriverId),
  candidates: Schema.Array(ConflictCandidate),
});
export type MeasuredConflict = typeof MeasuredConflict.Type;

// A driver that measured nothing: why, what the UI calls it, and whether its
// tool is installed at all (false: missing; true: there but unusable).
export const SkippedDriver = Schema.Struct({
  driver: Schema.String,
  reason: Schema.String,
  label: Schema.String,
  installed: Schema.Boolean,
});
export type SkippedDriver = typeof SkippedDriver.Type;

export const ownerBytes = (owner: MeasuredOwner) =>
  owner.claims.reduce((total, claim) => total + claim.bytes, 0);

export const ownerItemKey = (owner: Pick<MeasuredOwner, "driver" | "key">) =>
  `${owner.driver}/${owner.key}`;

const facetsText = (owner: MeasuredOwner) => {
  const facets = [
    ...new Set(owner.claims.flatMap((claim) => (claim.facet === null ? [] : [claim.facet]))),
  ];
  return facets.length === 0 ? null : facets.join(" · ");
};

// Each owner as an item of its category, at its largest claim.
export const ownerItems = (owners: ReadonlyArray<MeasuredOwner>): ReadonlyArray<MeasureItem> =>
  owners.map((owner) =>
    measureItem({
      category: owner.category,
      key: ownerItemKey(owner),
      label: owner.label,
      path: owner.claims.toSorted((a, b) => b.bytes - a.bytes)[0]?.path ?? null,
      bytes: ownerBytes(owner),
      reclaimableBytes: owner.reclaimableBytes,
      potentialBytes: owner.potentialBytes,
      detail: facetsText(owner),
    }),
  );
