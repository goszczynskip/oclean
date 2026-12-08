// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { isAtOrUnder } from "./paths.ts";
import { MachineIdentity } from "./machineIdentity.ts";
import { ConfigFile } from "./configFile.ts";
import { KeyedHoldKind } from "./keepTarget.ts";
import {
  AbsolutePath,
  BundleId,
  Bytes,
  ConfigRevisionId,
  EpochSeconds,
  MeasureSnapshotId,
  RunId,
  SessionId,
  Sha256Hex,
  StepNo,
} from "./primitives.ts";

// What a run looks at: everything, one project (a repository and what is under
// it), or one worktree. A new run supersedes only open runs of the same scope.
export const RunScope = Schema.Union([
  Schema.TaggedStruct("All", {}),
  Schema.TaggedStruct("Project", { path: AbsolutePath }),
  Schema.TaggedStruct("Worktree", { path: AbsolutePath }),
]);
export type RunScope = typeof RunScope.Type;

export const ALL: RunScope = { _tag: "All" };

// Whether `path` is inside what the scope looks at.
export const scopeCovers = (scope: RunScope, path: AbsolutePath): boolean =>
  scope._tag === "All" || isAtOrUnder(path, scope.path);

export const sameScope = (a: RunScope, b: RunScope): boolean =>
  a._tag === b._tag && (a._tag === "All" || ("path" in b && a.path === b.path));

// A version of config.json. The newest one is in force; a run remembers the
// one it was planned on.
export const ConfigRevision = Schema.Struct({
  id: ConfigRevisionId,
  createdAt: EpochSeconds,
  sha256: Sha256Hex,
  file: ConfigFile,
});
export type ConfigRevision = typeof ConfigRevision.Type;

export const RunRecord = Schema.Struct({
  id: RunId,
  createdAt: EpochSeconds,
  scope: RunScope,
  session: Schema.NullOr(SessionId),
  // The config it was planned on; null for runs older than revisions.
  configRevisionId: Schema.NullOr(ConfigRevisionId),
  // The machine it ran on; null for runs made before machines were kept.
  machine: Schema.NullOr(MachineIdentity),
  // The measurement it was started from; null for the other runs.
  snapshot: Schema.NullOr(MeasureSnapshotId),
  // The owner paused it: no step starts until they resume it.
  paused: Schema.Boolean,
});
export type RunRecord = typeof RunRecord.Type;

// Which step made an archive; Import: no stored run did (the Python version
// made it). Either way the archive is on disk and restores its repository.
export const ArchiveOrigin = Schema.Union([
  Schema.TaggedStruct("Step", { runId: RunId, stepNo: StepNo }),
  Schema.TaggedStruct("Import", {}),
]);
export type ArchiveOrigin = typeof ArchiveOrigin.Type;

// An archive that is still on disk. It matches its repository as long as the
// repository has no activity after `createdAt`.
export const ArchiveRecord = Schema.Struct({
  id: Schema.Int,
  file: AbsolutePath,
  repo: AbsolutePath,
  sha256: Sha256Hex,
  bytes: Bytes,
  createdAt: EpochSeconds,
  origin: ArchiveOrigin,
});
export type ArchiveRecord = typeof ArchiveRecord.Type;

export interface NewArchive {
  readonly file: AbsolutePath;
  readonly repo: AbsolutePath;
  readonly sha256: Sha256Hex;
  readonly bytes: Bytes;
  readonly createdAt: EpochSeconds;
  readonly origin: ArchiveOrigin;
}

// Who asked for a hold: the command line, a decision on a step, or the GUI.
export const HoldOrigin = Schema.Literals(["Cli", "Decision", "Gui"]);
export type HoldOrigin = typeof HoldOrigin.Type;

// The owner's wish to keep a repository (by path) or an app (by bundle id).
// `until` null keeps it for good.
export const RepoHold = Schema.TaggedStruct("Repo", {
  path: AbsolutePath,
  origin: HoldOrigin,
  createdAt: EpochSeconds,
  until: Schema.NullOr(EpochSeconds),
});
export const AppHold = Schema.TaggedStruct("App", {
  bundleId: BundleId,
  // How the owner knew the app, and where it was, when they kept it.
  label: Schema.NullOr(Schema.String),
  path: Schema.NullOr(AbsolutePath),
  origin: HoldOrigin,
  createdAt: EpochSeconds,
  until: Schema.NullOr(EpochSeconds),
});
export const KeyedHold = Schema.TaggedStruct("Keyed", {
  kind: KeyedHoldKind,
  key: Schema.String,
  label: Schema.NullOr(Schema.String),
  origin: HoldOrigin,
  createdAt: EpochSeconds,
  until: Schema.NullOr(EpochSeconds),
});
export type RepoHold = typeof RepoHold.Type;
export type AppHold = typeof AppHold.Type;
export type KeyedHold = typeof KeyedHold.Type;

export const HoldRecord = Schema.Union([RepoHold, AppHold, KeyedHold]);
export type HoldRecord = typeof HoldRecord.Type;

export const repoHolds = (holds: ReadonlyArray<HoldRecord>): ReadonlyArray<RepoHold> =>
  holds.filter((hold): hold is RepoHold => hold._tag === "Repo");

export const appHolds = (holds: ReadonlyArray<HoldRecord>): ReadonlyArray<AppHold> =>
  holds.filter((hold): hold is AppHold => hold._tag === "App");

export const keyedHolds = (holds: ReadonlyArray<HoldRecord>): ReadonlyArray<KeyedHold> =>
  holds.filter((hold): hold is KeyedHold => hold._tag === "Keyed");

export const isKeyHeld = (holds: ReadonlyArray<HoldRecord>, kind: KeyedHoldKind, key: string) =>
  keyedHolds(holds).some((hold) => hold.kind === kind && hold.key === key);

export const AppSighting = Schema.Struct({
  path: AbsolutePath,
  bundleId: BundleId,
  lastUsed: Schema.NullOr(EpochSeconds),
  modified: EpochSeconds,
});
export type AppSighting = typeof AppSighting.Type;

// What an app bundle measured, for the version it had then: its modification
// time. An updated app is measured again.
export const AppMeasure = Schema.Struct({
  path: AbsolutePath,
  bundleId: BundleId,
  modified: EpochSeconds,
  bytes: Bytes,
  // A 64px PNG of the app's icon, base64; null when it has none we can read.
  icon: Schema.NullOr(Schema.String),
});
export type AppMeasure = typeof AppMeasure.Type;
