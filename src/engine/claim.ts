// Drivers only claim; ownership.ts settles who wins. The evidence is kept so the UI can say why and
// verify can re-check the same facts.
// Laws: tests/oracles/ownership.oracle.test.ts (O1–O5)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { AbsolutePath, BundleId } from "../domain/primitives.ts";
import { AppGroupId, DriverId, NodeId, OwnerKey, RuleId, TeamId } from "./ids.ts";

export const OwnerRef = Schema.Struct({
  driver: DriverId,
  key: OwnerKey,
  // What the UI calls it: "Slack", "pnpm store", "OneDrive".
  label: Schema.String,
});
export type OwnerRef = typeof OwnerRef.Type;

// Why a path is the owner's, strongest first in `strengths`.
export const Evidence = Schema.Union([
  // Folder named exactly by an installed bundle's id (Caches/<id>, Preferences/<id>.plist).
  Schema.TaggedStruct("BundleId", { bundleId: BundleId }),
  // <id>.ShipIt, <id>.helper: the longest installed prefix.
  Schema.TaggedStruct("BundleIdPrefix", { bundleId: BundleId, name: Schema.String }),
  Schema.TaggedStruct("TeamId", { teamId: TeamId }),
  // .com.apple.containermanagerd.metadata.plist of a container.
  Schema.TaggedStruct("ContainerMetadata", {
    identifier: Schema.String,
    applicationBundle: Schema.NullOr(AbsolutePath),
  }),
  Schema.TaggedStruct("AppGroup", { group: AppGroupId }),
  // The tool said where its data is: `pnpm store path`, `npm config get cache`.
  Schema.TaggedStruct("ToolReported", { command: Schema.String, said: Schema.String }),
  // A rule of the ported path knowledge (rules/<driverId>.ts).
  Schema.TaggedStruct("PathRule", { rule: RuleId }),
  // CFBundleName, display name, executable or Electron package name.
  Schema.TaggedStruct("Name", { name: Schema.String, source: Schema.String }),
  Schema.TaggedStruct("LaunchAgentProgram", { label: Schema.String, program: AbsolutePath }),
  // A File Provider domain or iCloud's Mobile Documents.
  Schema.TaggedStruct("CloudRoot", { provider: Schema.String }),
  // Another filesystem mounted here (st_dev differs), such as CoreDevice's DeviceFS.
  Schema.TaggedStruct("MountPoint", { fsType: Schema.String }),
  // The residual owner's catch-all claim.
  Schema.TaggedStruct("Fallback", {}),
]);
export type Evidence = typeof Evidence.Type;

// How strongly a claim holds against another claim on the very same path.
// Nesting is settled by depth first (the deeper path wins below it); strength
// only breaks ties on one path.
export const Strength = Schema.Literals(["Exact", "Rule", "Heuristic", "Fallback"]);
export type Strength = typeof Strength.Type;
export const strengths = Strength.literals;

// Exclude: not this disk's bytes (another filesystem): never walked, never
//   counted, never acted on.
// Sealed: counted for the owner, and no other driver may claim or act inside
//   (a cloud folder: deleting there deletes in the cloud).
export const Boundary = Schema.Literals(["Exclude", "Sealed"]);
export type Boundary = typeof Boundary.Type;

export const Claim = Schema.Struct({
  path: AbsolutePath,
  owner: OwnerRef,
  strength: Strength,
  evidence: Schema.NonEmptyArray(Evidence),
  // A part of the owner's footprint ("Cache", "Bundle", "Data", "Leftover"),
  // so actions of one owner can name what they free without double counting.
  facet: Schema.NullOr(Schema.String),
  boundary: Schema.NullOr(Boundary),
  // The node of its owner's graph it belongs to (graph.ts); missing for
  // owners without a graph.
  node: Schema.optionalKey(NodeId),
});
export type Claim = typeof Claim.Type;

export const ownerId = (owner: OwnerRef) => `${owner.driver}/${owner.key}`;

export const sameOwner = (a: OwnerRef, b: OwnerRef) => a.driver === b.driver && a.key === b.key;
