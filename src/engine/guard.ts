// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12: the guards of its deletion pipeline
// (lib/core/file_ops.sh) and its tri-state process probe (lib/core/base.sh).
// Laws: tests/oracles/guards.oracle.test.ts (G1: only Pass lets an action run)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { Medium } from "../domain/medium.ts";
import { AbsolutePath, BundleId, EpochSeconds, NonNegativeInt } from "../domain/primitives.ts";
import type { Blocker } from "../domain/blocker.ts";
import { AppGroupId, TeamId } from "./ids.ts";

const Paths = Schema.NonEmptyArray(AbsolutePath);

export const Guard = Schema.Union([
  // No process of these apps or tools: bundle ids (and their helpers'),
  // executable names (pgrep -x) and bundle paths (pgrep -f '<path>/Contents/').
  Schema.TaggedStruct("ProcessNotRunning", {
    bundleIds: Schema.Array(BundleId),
    names: Schema.Array(Schema.String),
    bundlePaths: Schema.Array(AbsolutePath),
    // The app's profile lets its background helpers (what its Quit does not end) run while the
    // step acts (drivers/appFootprint/profiles.ts: AppOnly); left out, nothing of it may run.
    helpers: Schema.optionalKey(Schema.Literal("MayRun")),
  }),
  // Nothing inside changed after `since` (the planned-on time, or an idle
  // threshold such as 30 days for leftovers).
  // `each`: its paths are items of their own (a cache per app): one that changed is left out of
  // the step, the others go (owner report 2026-12-05, run 1 step 122: one of ~170 metal caches,
  // OpenCode's helper's, changed and skipped them all); without it, one change stops the step.
  Schema.TaggedStruct("NotModifiedSince", {
    paths: Paths,
    since: EpochSeconds,
    each: Schema.optionalKey(Schema.Boolean),
  }),
  // The very file the plan saw: same device and inode (TOCTOU).
  Schema.TaggedStruct("SameIdentity", {
    path: AbsolutePath,
    device: NonNegativeInt,
    inode: NonNegativeInt,
  }),
  // Not another filesystem mounted at the path.
  Schema.TaggedStruct("NotMountPoint", { paths: Paths }),
  // Not a critical root, not on the protection list, and not reaching one
  // through a symlink (protection.ts).
  Schema.TaggedStruct("NotProtected", { paths: Paths }),
  // No open handle inside (lsof): SQLite families, downloads in flight.
  Schema.TaggedStruct("NoOpenHandles", { paths: Paths }),
  // For leftovers: the app inventory is complete and none of these is
  // installed, confirmed by Spotlight.
  Schema.TaggedStruct("OwnerAbsent", {
    bundleIds: Schema.Array(BundleId),
    teamIds: Schema.Array(TeamId),
    groups: Schema.Array(AppGroupId),
  }),
  Schema.TaggedStruct("ToolAvailable", { tool: Schema.String }),
  // Not inside a cloud folder: deleting there deletes in the cloud. Checked
  // against the ownership map's Sealed claims.
  Schema.TaggedStruct("NotCloudFolder", { paths: Paths }),
  // iCloud says these are uploaded, unpinned and free of conflicts.
  Schema.TaggedStruct("CloudSynced", { paths: Paths }),
  // No simulator booted (xcrun simctl list devices booted).
  Schema.TaggedStruct("NoBootedSimulator", {}),
  // Needs an administrator: never runs unattended; the UI says why.
  Schema.TaggedStruct("AdminRequired", { reason: Schema.String }),
  // Law M4: each path is on the medium and mount it was planned on (domain/medium.ts); unmounted,
  // remounted or moved to another disk since, the step stops. The engine adds it to every proposal
  // that acts.
  Schema.TaggedStruct("SameMedium", {
    places: Schema.NonEmptyArray(
      Schema.Struct({ path: AbsolutePath, medium: Medium, mount: Schema.NullOr(AbsolutePath) }),
    ),
  }),
]);
export type Guard = typeof Guard.Type;

// What one guard found; a failure the owner can deal with (an app open, a
// simulator booted) names its blocker.
// A path a step goes without, and why (NotModifiedSince `each`).
export interface LeftOut {
  readonly path: AbsolutePath;
  readonly reason: string;
}

export type Probe =
  | { readonly _tag: "Pass"; readonly leftOut?: ReadonlyArray<LeftOut> }
  | { readonly _tag: "Fail"; readonly reason: string; readonly blocker?: Blocker }
  | { readonly _tag: "Unknown"; readonly reason: string };

export const pass: Probe = { _tag: "Pass" };
export const fail = (reason: string, blocker?: Blocker): Probe =>
  blocker === undefined ? { _tag: "Fail", reason } : { _tag: "Fail", reason, blocker };
export const unknown = (reason: string): Probe => ({ _tag: "Unknown", reason });

// What verify decides: run, or not now and why (each guard's reason), with
// what the owner can deal with to let it run.
export type Verdict =
  | { readonly _tag: "Go"; readonly leftOut?: ReadonlyArray<LeftOut> }
  | {
      readonly _tag: "Stop";
      readonly reasons: ReadonlyArray<string>;
      readonly blockers?: ReadonlyArray<Blocker>;
    };

export const go: Verdict = { _tag: "Go" };

// All guards must pass; Unknown stops like Fail, and says it did not know.
export const decide = (probes: ReadonlyArray<Probe>): Verdict => {
  const reasons = probes.flatMap((probe) => {
    if (probe._tag === "Pass") return [];
    return probe._tag === "Fail" ? [probe.reason] : [`could not tell: ${probe.reason}`];
  });
  const blockers = probes.flatMap((probe) =>
    probe._tag === "Fail" && probe.blocker !== undefined ? [probe.blocker] : [],
  );
  if (reasons.length > 0) return stop(reasons, blockers);
  const leftOut = probes.flatMap((probe) => (probe._tag === "Pass" ? (probe.leftOut ?? []) : []));
  return leftOut.length === 0 ? go : { _tag: "Go", leftOut };
};

// A stop names blockers only when there are some.
export const stop = (
  reasons: ReadonlyArray<string>,
  blockers: ReadonlyArray<Blocker> = [],
): Verdict =>
  blockers.length === 0 ? { _tag: "Stop", reasons } : { _tag: "Stop", reasons, blockers };

// Xcode and its tools, idle: the processes Xcode's data must not be cleaned
// under (DerivedData, simulator caches).
export const xcodeIdle: Guard = {
  _tag: "ProcessNotRunning",
  bundleIds: [],
  names: ["Xcode", "xcodebuild", "xctest", "XCTRunner", "XCBBuildService", "swift-frontend"],
  bundlePaths: [],
};

export const toolIdle = (...names: ReadonlyArray<string>): Guard => ({
  _tag: "ProcessNotRunning",
  bundleIds: [],
  names,
  bundlePaths: [],
});
