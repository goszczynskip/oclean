// Laws: tests/oracles/fromMeasure.oracle.test.ts (F1–F3)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { OwnerRef } from "../engine/claim.ts";
import { OwnerNode } from "../engine/graph.ts";
import { MachineId } from "./machineIdentity.ts";
import { OwnerAction } from "./ownerAction.ts";
import { ConfigRevisionId, EpochSeconds, MeasureSnapshotId } from "./primitives.ts";

export const MeasuredSnapshot = Schema.Struct({
  id: MeasureSnapshotId,
  takenAt: EpochSeconds,
  machine: MachineId,
  // Null when no config revision was recorded yet: never run from.
  configRevision: Schema.NullOr(ConfigRevisionId),
});
export type MeasuredSnapshot = typeof MeasuredSnapshot.Type;

export const MeasuredAction = Schema.Struct({ owner: OwnerRef, ...OwnerAction.fields });
export type MeasuredAction = typeof MeasuredAction.Type;

export const MeasuredActs = Schema.Struct({
  snapshot: MeasuredSnapshot,
  actions: Schema.Array(MeasuredAction),
});
export type MeasuredActs = typeof MeasuredActs.Type;

// An owner of a measurement with every action its driver offered and its
// graph: what a selection's stops expand against (engine/selection.ts).
export const MeasuredOwnerActs = Schema.Struct({
  // `<driver>/<key>`, as its item is keyed.
  key: Schema.String,
  driver: Schema.String,
  actions: Schema.Array(OwnerAction),
  nodes: Schema.Array(OwnerNode),
});
export type MeasuredOwnerActs = typeof MeasuredOwnerActs.Type;
