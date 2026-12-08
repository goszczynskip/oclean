// Every fact is stored once; a run's status and a repository's last `git gc` are derived.
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  confirmCheck,
  decisionCheck,
  discardCheck,
  blockerCheck,
  freedBytesCheck,
  holdKindCheck,
  holdOriginCheck,
  kindCheck,
  measureCategoryCheck,
  measurePhaseCheck,
  measurePhaseStatusCheck,
  measureStatusCheck,
  runScopeCheck,
  stateShapeCheck,
} from "./checks.ts";

// Every version of config.json the program has seen, in order; the newest is
// in force. A config changed back gets a new revision, so the newest id is
// always the one in force.
export const configRevision = sqliteTable("config_revision", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: integer("created_at").notNull(),
  // Of the canonical JSON in `body`.
  sha256: text("sha256").notNull(),
  body: text("body").notNull(),
});

// The machines this program ran on, each once: the root of every owner's
// graph. The id is the hardware's (system/Machine.ts); the label its host
// name as last seen.
export const machine = sqliteTable("machine", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  firstSeenAt: integer("first_seen_at").notNull(),
});

// What the run was asked to do. Its status is a projection of its steps.
export const run = sqliteTable(
  "run",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: integer("created_at").notNull(),
    // What the run looks at: All, Project or Worktree.
    scopeKind: text("scope_kind").notNull().default("All"),
    // The project's or worktree's path; null for All.
    scope: text("scope"),
    session: text("session"),
    // The config the run was planned on.
    configRevisionId: integer("config_revision_id").references(() => configRevision.id),
    // The machine it ran on; null for runs made before machines were kept.
    machineId: text("machine_id").references((): AnySQLiteColumn => machine.id),
    // The measurement it was started from (`apply --from-measure`): the
    // owner chose its steps there, so a step that needs more from them asks
    // (domain/ask.ts); null for the other runs.
    snapshotId: integer("snapshot_id").references((): AnySQLiteColumn => measureSnapshot.id),
    // The owner paused it: no step starts until they resume it.
    paused: integer("paused").notNull().default(0),
  },
  () => [check("run_scope", sql.raw(runScopeCheck)), check("run_paused", sql`paused IN (0, 1)`)],
);

export const step = sqliteTable(
  "step",
  {
    runId: integer("run_id")
      .notNull()
      .references(() => run.id),
    no: integer("no").notNull(),
    kind: text("kind").notNull(),
    subject: text("subject").notNull(),
    // The kind's own fields and the facts it was planned on, as JSON.
    spec: text("spec").notNull(),
    state: text("state").notNull(),
    approvedAt: integer("approved_at"),
    discardChanges: integer("discard_changes").notNull().default(0),
    // The owner confirmed that it removes something for good.
    confirmDestructive: integer("confirm_destructive").notNull().default(0),
    // What the owner decided; present exactly when approved.
    decision: text("decision"),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
    // Why a step failed, was invalidated or was withdrawn; a done step's note.
    detail: text("detail"),
    // What a done step freed, and how it knows: Measured or Reported.
    freedBytes: integer("freed_bytes"),
    freedBy: text("freed_by"),
    // What held an invalidated step back that the owner can deal with, as
    // JSON (domain/blocker.ts).
    blocker: text("blocker"),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.no] }),
    index("step_subject").on(table.subject),
    index("step_state").on(table.state),
    check("step_kind", sql.raw(kindCheck)),
    check("step_state_shape", sql.raw(stateShapeCheck)),
    check("step_discard", sql.raw(discardCheck)),
    check("step_confirm", sql.raw(confirmCheck)),
    check("step_decision", sql.raw(decisionCheck)),
    check("step_no", sql`${table.no} >= 1`),
    check("step_freed", sql.raw(freedBytesCheck)),
    check("step_blocker", sql.raw(blockerCheck)),
  ],
);

export const archive = sqliteTable(
  "archive",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    file: text("file").notNull().unique(),
    repo: text("repo").notNull(),
    sha256: text("sha256").notNull(),
    bytes: integer("bytes").notNull(),
    createdAt: integer("created_at").notNull(),
    // Where it came from: an Archive step, or the import of the old state file.
    origin: text("origin").notNull(),
    runId: integer("run_id"),
    stepNo: integer("step_no"),
    deletedAt: integer("deleted_at"),
  },
  (table) => [
    foreignKey({ columns: [table.runId, table.stepNo], foreignColumns: [step.runId, step.no] }),
    uniqueIndex("archive_present_repo")
      .on(table.repo)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "archive_origin",
      sql.raw(
        "(origin = 'Step' AND run_id IS NOT NULL AND step_no IS NOT NULL)" +
          " OR (origin = 'Import' AND run_id IS NULL AND step_no IS NULL)",
      ),
    ),
  ],
);

// What a done step put in the Trash, and where the Trash put it: a run may empty exactly these
// (workflows/emptyTrash.ts), never anything else in the Trash. `emptied_at`: when it was emptied
// from there, or found gone (the owner took it back or emptied the Trash).
export const trashedPath = sqliteTable(
  "trashed_path",
  {
    runId: integer("run_id").notNull(),
    stepNo: integer("step_no").notNull(),
    path: text("path").notNull(),
    trashed: text("trashed").notNull(),
    emptiedAt: integer("emptied_at"),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.stepNo, table.trashed] }),
    foreignKey({ columns: [table.runId, table.stepNo], foreignColumns: [step.runId, step.no] }),
  ],
);

// The owner's wish to keep a repository (target: its path) or an app (target:
// its bundle id). Active while not released and not expired.
export const hold = sqliteTable(
  "hold",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind").notNull(),
    target: text("target").notNull(),
    // For an app: its name and path when it was kept.
    label: text("label"),
    path: text("path"),
    origin: text("origin").notNull(),
    createdAt: integer("created_at").notNull(),
    // Null keeps it for good.
    until: integer("until"),
    releasedAt: integer("released_at"),
  },
  (table) => [
    uniqueIndex("hold_unreleased_target")
      .on(table.kind, table.target)
      .where(sql`${table.releasedAt} IS NULL`),
    check("hold_kind", sql.raw(holdKindCheck)),
    check("hold_origin", sql.raw(holdOriginCheck)),
    check("hold_until", sql`${table.until} IS NULL OR ${table.until} > ${table.createdAt}`),
  ],
);

// What an app bundle measured, for the version it had. Replaced when the app
// changes.
export const appMeasure = sqliteTable(
  "app_measure",
  {
    path: text("path").primaryKey(),
    bundleId: text("bundle_id").notNull(),
    modified: integer("modified").notNull(),
    bytes: integer("bytes").notNull(),
    icon: text("icon"),
  },
  (table) => [check("app_measure_bytes", sql`${table.bytes} >= 0`)],
);

// A measurement of the disk: the volume, then one entry per category and
// project. The newest one is what the dashboard shows.
export const measureSnapshot = sqliteTable("measure_snapshot", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // When measuring started. How long measuring took is derived: taken_at -
  // started_at.
  startedAt: integer("started_at").notNull(),
  // When measuring finished.
  takenAt: integer("taken_at").notNull(),
  // Null when the volume could not be read.
  volumeTotal: integer("volume_total"),
  // What Finder calls available: the container's free space, without what the
  // system could purge.
  volumeAvailable: integer("volume_available"),
  // What the system could purge besides; null when nothing told it.
  volumePurgeable: integer("volume_purgeable"),
  // The machine measured.
  machineId: text("machine_id")
    .notNull()
    .references((): AnySQLiteColumn => machine.id),
  // The config it was measured with; null when no revision was recorded yet.
  // A run started from the measurement needs the config unchanged.
  configRevisionId: integer("config_revision_id").references(
    (): AnySQLiteColumn => configRevision.id,
  ),
});

export const measureEntry = sqliteTable(
  "measure_entry",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => measureSnapshot.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    // The repository the bytes belong to; null for none.
    project: text("project"),
    bytes: integer("bytes").notNull(),
    reclaimableBytes: integer("reclaimable_bytes").notNull(),
    // What a source the config turns off would free besides.
    potentialBytes: integer("potential_bytes").notNull().default(0),
    status: text("status").notNull(),
    note: text("note"),
  },
  (table) => [
    index("measure_entry_snapshot").on(table.snapshotId),
    check("measure_entry_category", sql.raw(measureCategoryCheck)),
    check("measure_entry_status", sql.raw(measureStatusCheck)),
    check(
      "measure_entry_bytes",
      sql`${table.bytes} >= 0 AND ${table.reclaimableBytes} >= 0 AND ${table.reclaimableBytes} <= ${table.bytes}`,
    ),
    check(
      "measure_entry_potential",
      sql`${table.potentialBytes} >= 0 AND ${table.reclaimableBytes} + ${table.potentialBytes} <= ${table.bytes}`,
    ),
  ],
);

// What makes up each category of a measurement: its items, bounded and
// reconciled with the category's entries (domain/measureItem.ts). A client
// reads them for one category at a time.
export const measureItem = sqliteTable(
  "measure_item",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => measureSnapshot.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    // Stable within its category: a bundle id, an image id, a udid, a path.
    key: text("key").notNull(),
    label: text("label").notNull(),
    path: text("path"),
    bytes: integer("bytes").notNull(),
    reclaimableBytes: integer("reclaimable_bytes").notNull(),
    potentialBytes: integer("potential_bytes").notNull(),
    // The repository it belongs to; null for none.
    project: text("project"),
    detail: text("detail"),
    lastUsed: integer("last_used"),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.category, table.key] }),
    check("measure_item_category", sql.raw(measureCategoryCheck)),
    check(
      "measure_item_bytes",
      sql`${table.bytes} >= 0 AND ${table.reclaimableBytes} >= 0 AND ${table.potentialBytes} >= 0 AND ${table.reclaimableBytes} + ${table.potentialBytes} <= ${table.bytes}`,
    ),
  ],
);

// How long each phase of a measurement took, and how it ended.
export const measurePhase = sqliteTable(
  "measure_phase",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => measureSnapshot.id, { onDelete: "cascade" }),
    phase: text("phase").notNull(),
    durationMs: integer("duration_ms").notNull(),
    status: text("status").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.phase] }),
    check("measure_phase_phase", sql.raw(measurePhaseCheck)),
    check("measure_phase_status", sql.raw(measurePhaseStatusCheck)),
    check("measure_phase_duration", sql`${table.durationMs} >= 0`),
  ],
);

// What a measurement knew of each project besides its bytes.
export const measureProject = sqliteTable(
  "measure_project",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => measureSnapshot.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    worktrees: integer("worktrees").notNull(),
    mergedPrs: integer("merged_prs").notNull(),
    lastActivity: integer("last_activity"),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.path] }),
    check("measure_project_counts", sql`${table.worktrees} >= 0 AND ${table.mergedPrs} >= 0`),
  ],
);

// What a folder held when it last was measured, with the fingerprint it had
// then (what its folders and git said). Measuring again with the same
// fingerprint, not too long after, reuses the bytes instead of reading the
// folder; any change to the fingerprint measures it again. One row per path.
export const sizeCache = sqliteTable(
  "size_cache",
  {
    path: text("path").primaryKey(),
    fingerprint: text("fingerprint").notNull(),
    bytes: integer("bytes").notNull(),
    measuredAt: integer("measured_at").notNull(),
  },
  (table) => [check("size_cache_bytes", sql`${table.bytes} >= 0`)],
);
