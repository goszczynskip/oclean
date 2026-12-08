import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { measureCategoryCheck } from "./checks.ts";
import { measureSnapshot } from "./schema.ts";

// The engine's owners in a measurement: who they are and what a run would
// free of them. Each is also an item of its category (measure_item, bounded).
export const measureOwner = sqliteTable(
  "measure_owner",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => measureSnapshot.id, { onDelete: "cascade" }),
    driver: text("driver").notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    category: text("category").notNull(),
    complete: integer("complete", { mode: "boolean" }).notNull(),
    reclaimableBytes: integer("reclaimable_bytes").notNull(),
    potentialBytes: integer("potential_bytes").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.driver, table.key] }),
    check("measure_owner_category", sql.raw(measureCategoryCheck)),
    check(
      "measure_owner_bytes",
      sql`${table.reclaimableBytes} >= 0 AND ${table.potentialBytes} >= 0`,
    ),
  ],
);

// Each owner's graph (engine/graph.ts): its nodes, each under its owner, under
// another node of it (`parent`), or under whatever holds a path (`parent_path`,
// resolved against the measurement's claims when read). The node's kind and
// facts are one JSON value (NodeFacts), decoded when read.
export const measureNode = sqliteTable(
  "measure_node",
  {
    snapshotId: integer("snapshot_id").notNull(),
    driver: text("driver").notNull(),
    key: text("key").notNull(),
    id: text("id").notNull(),
    parent: text("parent"),
    parentPath: text("parent_path"),
    // Whether the parent path was there when measured; null without one.
    parentPresent: integer("parent_present", { mode: "boolean" }),
    label: text("label").notNull(),
    facts: text("facts").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.driver, table.key, table.id] }),
    foreignKey({
      columns: [table.snapshotId, table.driver, table.key],
      foreignColumns: [measureOwner.snapshotId, measureOwner.driver, measureOwner.key],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.snapshotId, table.driver, table.key, table.parent],
      foreignColumns: [table.snapshotId, table.driver, table.key, table.id],
    }).onDelete("cascade"),
    check(
      "measure_node_parent",
      sql`(${table.parent} IS NULL OR ${table.parentPath} IS NULL) AND (${table.parentPath} IS NULL) = (${table.parentPresent} IS NULL)`,
    ),
  ],
);

// What each owner won: one row per claimed path, with its own bytes (nested
// claims of others taken out) and its facet. An owner's bytes are their sum.
export const measureClaim = sqliteTable(
  "measure_claim",
  {
    snapshotId: integer("snapshot_id").notNull(),
    path: text("path").notNull(),
    driver: text("driver").notNull(),
    key: text("key").notNull(),
    facet: text("facet"),
    bytes: integer("bytes").notNull(),
    // Not read at all: its bytes are unknown, not zero.
    unreadable: integer("unreadable", { mode: "boolean" }).notNull(),
    // The node of its owner's graph it belongs to; null without one.
    node: text("node"),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.path] }),
    index("measure_claim_owner").on(table.snapshotId, table.driver, table.key),
    foreignKey({
      columns: [table.snapshotId, table.driver, table.key],
      foreignColumns: [measureOwner.snapshotId, measureOwner.driver, measureOwner.key],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.snapshotId, table.driver, table.key, table.node],
      foreignColumns: [measureNode.snapshotId, measureNode.driver, measureNode.key, measureNode.id],
    }).onDelete("cascade"),
    check("measure_claim_bytes", sql`${table.bytes} >= 0`),
  ],
);

// What each owner's driver offered for it (or only reported), as measured
// (domain/measureOwner.ts OwnerAction).
export const measureAction = sqliteTable(
  "measure_action",
  {
    snapshotId: integer("snapshot_id").notNull(),
    driver: text("driver").notNull(),
    key: text("key").notNull(),
    id: text("id").notNull(),
    kind: text("kind").notNull(),
    mode: text("mode").notNull(),
    alternativeOf: text("alternative_of"),
    preselect: integer("preselect", { mode: "boolean" }).notNull(),
    risk: text("risk").notNull(),
    // What comes back of what it removes; with risk and effect, whether it
    // is Safe or Destructive (domain/safety.ts), derived when read.
    regenerates: text("regenerates").notNull().default("Unknown"),
    frees: integer("frees"),
    why: text("why").notNull(),
    details: text("details"),
    effect: text("effect").notNull(),
    hint: text("hint"),
    open: text("open"),
    // The node it acts on, and whether it removes that node whole.
    node: text("node"),
    whole: integer("whole", { mode: "boolean" }).notNull().default(false),
    // Offered but not due: no run plans it; the owner chooses it here.
    due: integer("due", { mode: "boolean" }).notNull().default(true),
    // The facts its driver planned it on (JSON; null is JSON too).
    facts: text("facts", { mode: "json" }),
    // What a run started from this measurement acts with besides the above
    // (JSON, domain/ownerAction.ts ActionAct): targets, the effect's
    // arguments, guards and consent. Null for a report-only action, which is
    // never run from.
    act: text("act", { mode: "json" }),
  },
  (table) => [
    primaryKey({ columns: [table.snapshotId, table.driver, table.key, table.id] }),
    foreignKey({
      columns: [table.snapshotId, table.driver, table.key],
      foreignColumns: [measureOwner.snapshotId, measureOwner.driver, measureOwner.key],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.snapshotId, table.driver, table.key, table.node],
      foreignColumns: [measureNode.snapshotId, measureNode.driver, measureNode.key, measureNode.id],
    }).onDelete("cascade"),
    check("measure_action_whole", sql`${table.node} IS NOT NULL OR ${table.whole} = 0`),
    check("measure_action_act", sql`${table.act} IS NULL OR ${table.effect} != 'ReportOnly'`),
    check("measure_action_frees", sql`${table.frees} IS NULL OR ${table.frees} >= 0`),
  ],
);

// Paths two drivers claimed equally strongly in a measurement: which driver
// the owner chose (null: undecided, the bytes stayed with the residual), and
// what each candidate would have done, as JSON (domain/measureOwner.ts).
export const measureConflict = sqliteTable(
  "measure_conflict",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => measureSnapshot.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    bytes: integer("bytes"),
    decided: text("decided"),
    candidates: text("candidates").notNull(),
  },
  (table) => [primaryKey({ columns: [table.snapshotId, table.path] })],
);

// Drivers that measured nothing in a measurement, and why.
export const measureSkippedDriver = sqliteTable(
  "measure_skipped_driver",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => measureSnapshot.id, { onDelete: "cascade" }),
    driver: text("driver").notNull(),
    reason: text("reason").notNull(),
    label: text("label").notNull(),
    installed: integer("installed", { mode: "boolean" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.snapshotId, table.driver] })],
);

// Places a measurement did not walk into or could not read, and why (system/Places.ts).
export const measureSkippedPlace = sqliteTable(
  "measure_skipped_place",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => measureSnapshot.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    reason: text("reason").notNull(),
  },
  (table) => [primaryKey({ columns: [table.snapshotId, table.path] })],
);
