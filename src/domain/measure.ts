// Totals and statuses per category are derived, never stored.
// Laws: tests/oracles/ownership.oracle.test.ts (O1–O4: each byte counted once)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { isStrictlyUnder, lastSegment } from "./paths.ts";
import {
  ConfigRevisionId,
  AbsolutePath,
  Bytes,
  EpochSeconds,
  MeasureSnapshotId,
  NonNegativeInt,
  Sha256Hex,
} from "./primitives.ts";
import { MachineIdentity } from "./machineIdentity.ts";
import { MeasureItem } from "./measureItem.ts";
import { ToolUsage } from "./toolUsage.ts";
import { engineCategories } from "../engine/categories.ts";
import { MeasuredConflict, MeasuredOwner, SkippedDriver } from "./measureOwner.ts";
import { SkippedPlace } from "./medium.ts";
import { PhaseId, PhaseTiming } from "./measurePhase.ts";
import { StepCategory, stepCategories } from "./step.ts";
import { clampBytes } from "../text/bytes.ts";

// Complete: everything was measured. Partial: some of it could not be read
// (a folder without permission, a tool that stopped early). Unavailable:
// nothing could be measured (the source is off or its tool is missing).
export const MeasureStatus = Schema.Literals(["Complete", "Partial", "Unavailable"]);
export type MeasureStatus = typeof MeasureStatus.Type;

// The startup disk as Finder tells it: its capacity (the whole APFS
// container), what is available on it (Finder's figure, the container's free
// space) and, apart from it, what the system could purge when space is needed
// (local snapshots, evictable iCloud files, caches it manages). Purgeable is
// not counted in available: it is part of what is used. Without a source for
// it, nothing is purgeable.
export const Volume = Schema.Struct({
  totalBytes: Bytes,
  availableBytes: Bytes,
  purgeableBytes: Bytes,
});
export type Volume = typeof Volume.Type;

// The volume as a client shows it, with what is derived from it: what is
// used (as Finder counts it, the capacity less what is available, purgeable
// included) and the free space, the same as available.
export const VolumeView = Schema.Struct({
  ...Volume.fields,
  freeBytes: Bytes,
  usedBytes: Bytes,
});
export type VolumeView = typeof VolumeView.Type;

export const volumeView = (volume: Volume): VolumeView => ({
  ...volume,
  usedBytes: Bytes.make(Math.max(0, volume.totalBytes - volume.availableBytes)),
  freeBytes: volume.availableBytes,
});

export const MeasureEntry = Schema.Struct({
  category: StepCategory,
  // The repository the bytes belong to; null for what belongs to no project.
  project: Schema.NullOr(AbsolutePath),
  bytes: Bytes,
  // Of `bytes`, what the steps planned now would free.
  reclaimableBytes: Bytes,
  // Of the rest, what a source the config turns off would free if it were on.
  potentialBytes: Bytes,
  status: MeasureStatus,
  note: Schema.NullOr(Schema.String),
});
export type MeasureEntry = typeof MeasureEntry.Type;

// What is known of a project besides its bytes.
export const ProjectFacts = Schema.Struct({
  path: AbsolutePath,
  worktrees: NonNegativeInt,
  mergedPrs: NonNegativeInt,
  lastActivity: Schema.NullOr(EpochSeconds),
});
export type ProjectFacts = typeof ProjectFacts.Type;

const measurementFields = {
  // When measuring started.
  startedAt: EpochSeconds,
  // When measuring finished.
  takenAt: EpochSeconds,
  // Null when the volume could not be read.
  volume: Schema.NullOr(Volume),
  entries: Schema.Array(MeasureEntry),
  projects: Schema.Array(ProjectFacts),
  // How long each phase took.
  phases: Schema.Array(PhaseTiming),
  // Paths two drivers claim equally strongly, and whether the owner decided.
  conflicts: Schema.Array(MeasuredConflict),
  // Drivers that measured nothing here, and why.
  skippedDrivers: Schema.Array(SkippedDriver),
  // Places no walk went into (a medium no driver works on: OrbStack's ~/OrbStack) or that could not
  // be read, each once, with why (system/Places.ts).
  skippedPlaces: Schema.Array(SkippedPlace),
  // The machine measured.
  machine: MachineIdentity,
};

// A measurement as it is recorded: with what makes up each category.
export const Measurement = Schema.Struct({
  ...measurementFields,
  // Bounded and reconciled with the entries (measureItem.ts).
  items: Schema.Array(MeasureItem),
  // The engine's owners, with the claims that make them up; each is an item
  // of its category.
  owners: Schema.Array(MeasuredOwner),
  // The config it was measured with: a run started from it needs the same.
  configRevision: Schema.NullOr(ConfigRevisionId),
});
export type Measurement = typeof Measurement.Type;

// A measurement as it is read back for its view: the items are read only for
// one category at a time, when a client asks (`measure --items`).
export const MeasurementRecord = Schema.Struct({
  id: MeasureSnapshotId,
  ...measurementFields,
  // Which tools the repositories' dependencies were made with (derived from
  // the graph when read).
  tools: Schema.Array(ToolUsage),
  // How long the newest measurements took, in seconds, this one first; at
  // most ESTIMATE_FROM.
  recentDurations: Schema.Array(NonNegativeInt),
});
export type MeasurementRecord = typeof MeasurementRecord.Type;

// What `cleanup measure --json` prints and the dashboard reads.
// What a source the config turns off would free, and how to turn it on.
export const Potential = Schema.Struct({ bytes: Bytes, reason: Schema.String });
export type Potential = typeof Potential.Type;

export const CategoryView = Schema.Struct({
  category: StepCategory,
  bytes: Bytes,
  reclaimableBytes: Bytes,
  // Null when nothing more would be freed with every source on.
  potential: Schema.NullOr(Potential),
  status: MeasureStatus,
  notes: Schema.Array(Schema.String),
});
export type CategoryView = typeof CategoryView.Type;

export const ProjectView = Schema.Struct({
  path: AbsolutePath,
  name: Schema.String,
  bytes: Bytes,
  reclaimableBytes: Bytes,
  worktrees: NonNegativeInt,
  mergedPrs: NonNegativeInt,
  lastActivity: Schema.NullOr(EpochSeconds),
});
export type ProjectView = typeof ProjectView.Type;

export const MeasureView = Schema.Struct({
  snapshot: MeasureSnapshotId,
  takenAt: EpochSeconds,
  // How long measuring took, in seconds.
  durationSeconds: NonNegativeInt,
  // How long the next measurement may take, in seconds (expectedSeconds).
  expectedSeconds: NonNegativeInt,
  volume: Schema.NullOr(VolumeView),
  // The engine's categories and those the measurement has entries in, in a
  // fixed order: a category no driver measures any more (Worktrees, Caches
  // of older measurements) shows only when this measurement has it.
  categories: Schema.Array(CategoryView),
  // The largest first.
  projects: Schema.Array(ProjectView),
  measuredBytes: Bytes,
  reclaimableBytes: Bytes,
  // How long each phase took, for how long the next measurement may take.
  lastPhases: Schema.Array(
    Schema.Struct({ id: PhaseTiming.fields.id, durationMs: NonNegativeInt }),
  ),
  // "Needs your decision: which driver should handle this path"; the owner
  // answers in config.json (`ownership`). Decided ones are listed too.
  conflicts: Schema.Array(MeasuredConflict),
  skippedDrivers: Schema.Array(SkippedDriver),
  skippedPlaces: Schema.Array(SkippedPlace),
  // The machine measured: the graph's root.
  machine: MachineIdentity,
  // Per tool, how many repositories' dependencies it made, and how many of
  // those repositories are idle ("pnpm: used by 14 repos, 3 idle").
  tools: Schema.Array(ToolUsage),
  // Why no run may start from it now (too old, another machine's, taken with a config that means
  // something else): the panel says so where Clean is, before anything is asked. Null when one
  // may; left out by an older CLI.
  startRefusal: Schema.optionalKey(Schema.NullOr(Schema.String)),
  // How many of its actions runs took since it was taken (domain/settled.ts): its figures and items
  // are without them; the panel reads its items again when this moves. Left out by an older CLI.
  taken: Schema.optionalKey(NonNegativeInt),
});
export type MeasureView = typeof MeasureView.Type;

const sum = (values: ReadonlyArray<number>) =>
  Bytes.make(values.reduce((total, value) => total + value, 0));

// The category's status from its entries' statuses.
const combinedStatus = (statuses: ReadonlyArray<MeasureStatus>): MeasureStatus => {
  // No entries at all count as Unavailable too.
  if (statuses.every((status) => status === "Unavailable")) return "Unavailable";
  return statuses.every((status) => status === "Complete") ? "Complete" : "Partial";
};

// The source a category's potential needs, as Settings names it.
const SOURCE_OF: Partial<Record<StepCategory, string>> = {
  Docker: "Docker",
  Simulators: "Simulators",
  DevTools: "Developer tools",
  Packages: "Package stores",
  Runtimes: "Runtimes",
  Models: "AI models",
  // An app's caches and Apple's logs are planned with the caches switch.
  Apps: "Caches",
  AppleData: "Caches",
  Homebrew: "Caches",
  DevToolData: "Caches",
  Downloads: "Downloads",
};

const potentialOf = (category: StepCategory, bytes: Bytes): Potential | null =>
  bytes === 0 ? null : { bytes, reason: `enable ${SOURCE_OF[category] ?? category} in Settings` };

const categoryView = (record: MeasurementRecord) => (category: StepCategory) => {
  const entries = record.entries;
  const mine = entries.filter((entry) => entry.category === category);
  const notes = mine.flatMap((entry) => (entry.note === null ? [] : [entry.note]));
  return {
    category,
    bytes: sum(mine.map((entry) => entry.bytes)),
    reclaimableBytes: sum(mine.map((entry) => entry.reclaimableBytes)),
    potential: potentialOf(category, sum(mine.map((entry) => entry.potentialBytes))),
    // An engine category nothing was found in is empty, not unmeasured.
    status: mine.length === 0 ? "Complete" : combinedStatus(mine.map((entry) => entry.status)),
    notes: [...new Set(notes)],
  } satisfies CategoryView;
};

// The categories a measurement shows: the engine's, and any other it has
// entries in (an older measurement's), in the fixed order.
const shownCategories = (entries: ReadonlyArray<MeasureEntry>) => {
  const present = new Set(entries.map((entry) => entry.category));
  return stepCategories.filter(
    (category) => engineCategories.has(category) || present.has(category),
  );
};

const projectView =
  (entries: ReadonlyArray<MeasureEntry>) =>
  (facts: ProjectFacts): ProjectView => {
    const mine = entries.filter((entry) => entry.project === facts.path);
    return {
      ...facts,
      name: lastSegment(facts.path),
      bytes: sum(mine.map((entry) => entry.bytes)),
      reclaimableBytes: sum(mine.map((entry) => entry.reclaimableBytes)),
    };
  };

// How many of the newest measurements the next one is expected from.
export const ESTIMATE_FROM = 5;

// How long the next measurement may take: the median of the newest ones'
// durations (one unusually slow or quick moves it little); null before any.
// Laws: tests/measure-estimate.test.ts (ES1–ES4)
export const expectedSeconds = (durations: ReadonlyArray<number>): number | null => {
  const sorted = durations.slice(0, ESTIMATE_FROM).toSorted((a, b) => a - b);
  if (sorted.length === 0) return null;
  // The middle one; of an even count, the two middle ones' mean.
  const low = sorted[Math.ceil(sorted.length / 2) - 1] ?? 0;
  const high = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return Math.round((low + high) / 2);
};

// How long measuring took, derived from when it started and finished.
const durationOf = (measurement: MeasurementRecord) =>
  NonNegativeInt.make(Math.max(0, measurement.takenAt - measurement.startedAt));

export const measureView = (record: MeasurementRecord): MeasureView => {
  const categories = shownCategories(record.entries).map(categoryView(record));
  return {
    snapshot: record.id,
    takenAt: record.takenAt,
    durationSeconds: durationOf(record),
    expectedSeconds: NonNegativeInt.make(
      expectedSeconds(record.recentDurations) ?? durationOf(record),
    ),
    volume: record.volume === null ? null : volumeView(record.volume),
    categories,
    projects: record.projects
      .map(projectView(record.entries))
      .toSorted((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path)),
    measuredBytes: sum(categories.map((category) => category.bytes)),
    reclaimableBytes: sum(categories.map((category) => category.reclaimableBytes)),
    lastPhases: record.phases
      .toSorted((a, b) => PhaseId.literals.indexOf(a.id) - PhaseId.literals.indexOf(b.id))
      .map(({ id, durationMs }) => ({ id, durationMs })),
    conflicts: record.conflicts,
    skippedDrivers: record.skippedDrivers,
    skippedPlaces: record.skippedPlaces,
    machine: record.machine,
    tools: record.tools,
  };
};

interface EntryInput {
  readonly category: StepCategory;
  readonly project: AbsolutePath | null;
  readonly bytes: number;
  readonly reclaimableBytes: number;
  readonly potentialBytes?: number;
  readonly status?: MeasureStatus;
  readonly note?: string | null;
}

// An entry; what it could free, now and with every source on, never exceeds
// what it holds.
export const measureEntry = (input: EntryInput): MeasureEntry => {
  const bytes = Math.max(0, Math.round(input.bytes));
  const reclaimable = clampBytes(input.reclaimableBytes, bytes);
  return {
    category: input.category,
    project: input.project,
    bytes: Bytes.make(bytes),
    reclaimableBytes: Bytes.make(reclaimable),
    potentialBytes: Bytes.make(clampBytes(input.potentialBytes ?? 0, bytes - reclaimable)),
    status: input.status ?? "Complete",
    note: input.note ?? null,
  };
};

// A category that could not be measured, and why.
export const unavailableEntry = (category: StepCategory, note: string): MeasureEntry =>
  measureEntry({
    category,
    project: null,
    bytes: 0,
    reclaimableBytes: 0,
    status: "Unavailable",
    note,
  });

// A folder as measured: everything in it, and its rebuildable directories.
interface Footprint {
  readonly path: AbsolutePath;
  readonly gross: number;
  readonly artifacts: number;
}

// What each folder holds of its own: without its rebuildable directories and
// without the other measured folders inside it (a nested repository, a
// worktree kept inside its repository), which count for themselves.
export const ownBytes = (footprints: ReadonlyArray<Footprint>): ReadonlyMap<AbsolutePath, number> =>
  new Map(
    footprints.map((footprint) => {
      const nested = footprints.filter((other) => isStrictlyUnder(other.path, footprint.path));
      const direct = nested.filter(
        (other) => !nested.some((between) => isStrictlyUnder(other.path, between.path)),
      );
      const others = direct.reduce((total, other) => total + other.gross, 0);
      return [footprint.path, Math.max(0, footprint.gross - footprint.artifacts - others)];
    }),
  );

// A folder's bytes as last measured, and the fingerprint the folder had then.
export const CachedSize = Schema.Struct({
  path: AbsolutePath,
  fingerprint: Sha256Hex,
  bytes: Bytes,
  measuredAt: EpochSeconds,
});
export type CachedSize = typeof CachedSize.Type;
