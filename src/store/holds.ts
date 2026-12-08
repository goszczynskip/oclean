import { and, eq, gt, isNull, or } from "drizzle-orm";
import { Effect } from "effect";
import type { AbsolutePath, BundleId, EpochSeconds } from "../domain/primitives.ts";
import type { KeyedHoldKind } from "../domain/keepTarget.ts";
import { type HoldOrigin, HoldRecord } from "../domain/records.ts";
import { attempt, decodeAll } from "./attempt.ts";
import type { Db } from "./db.ts";
import * as tables from "./schema.ts";

type HoldRow = typeof tables.hold.$inferSelect;
// A row's kind: Repo, App, or the kind of a keyed hold.
type HoldKind = "Repo" | "App" | KeyedHoldKind;

export interface NewAppHold {
  readonly bundleId: BundleId;
  readonly label: string | null;
  readonly path: AbsolutePath | null;
  readonly origin: HoldOrigin;
  readonly at: EpochSeconds;
  readonly until: EpochSeconds | null;
}

export interface NewKeyedHold {
  readonly kind: KeyedHoldKind;
  readonly key: string;
  readonly label: string | null;
  readonly origin: HoldOrigin;
  readonly at: EpochSeconds;
  readonly until: EpochSeconds | null;
}

interface NewHoldRow {
  readonly kind: HoldKind;
  readonly target: string;
  readonly label: string | null;
  readonly path: string | null;
  readonly origin: HoldOrigin;
  readonly createdAt: number;
  readonly until: number | null;
}

const unreleased = (kind: HoldKind, target: string) =>
  and(eq(tables.hold.kind, kind), eq(tables.hold.target, target), isNull(tables.hold.releasedAt));

const activeRows = (db: Db, now: number) =>
  db
    .select()
    .from(tables.hold)
    .where(
      and(
        isNull(tables.hold.releasedAt),
        or(isNull(tables.hold.until), gt(tables.hold.until, now)),
      ),
    )
    .orderBy(tables.hold.id)
    .all();

const insertRow = (db: Db, row: NewHoldRow) =>
  db.transaction((tx) => {
    tx.update(tables.hold)
      .set({ releasedAt: row.createdAt })
      .where(unreleased(row.kind, row.target))
      .run();
    tx.insert(tables.hold).values(row).run();
  });

// Releases the target's hold, expired or not. Returns whether there was one.
const releaseRow = (db: Db, kind: HoldKind, target: string, at: number): boolean =>
  db.update(tables.hold).set({ releasedAt: at }).where(unreleased(kind, target)).run().changes ===
  1;

// A row as the domain's hold, for Schema to check.
const holdOf = (row: HoldRow) => {
  const common = { origin: row.origin, createdAt: row.createdAt, until: row.until };
  if (row.kind === "Repo") return { _tag: "Repo", path: row.target, ...common };
  if (row.kind === "App") {
    return { _tag: "App", bundleId: row.target, label: row.label, path: row.path, ...common };
  }
  return { _tag: "Keyed", kind: row.kind, key: row.target, label: row.label, ...common };
};

export const holdsApi = (db: Db) => ({
  activeHolds: (now: EpochSeconds) =>
    attempt("read holds", () => activeRows(db, now)).pipe(
      Effect.map((rows) => rows.map((row) => holdOf(row))),
      Effect.flatMap(decodeAll(HoldRecord, "read holds")),
    ),
  addRepoHold: (
    path: AbsolutePath,
    origin: HoldOrigin,
    at: EpochSeconds,
    until: EpochSeconds | null,
  ) =>
    attempt("add hold", () =>
      insertRow(db, {
        kind: "Repo",
        target: path,
        label: null,
        path: null,
        origin,
        createdAt: at,
        until,
      }),
    ),
  releaseRepoHold: (path: AbsolutePath, at: EpochSeconds) =>
    attempt("release hold", () => releaseRow(db, "Repo", path, at)),
  addAppHold: (input: NewAppHold) =>
    attempt("add hold", () =>
      insertRow(db, {
        kind: "App",
        target: input.bundleId,
        label: input.label,
        path: input.path,
        origin: input.origin,
        createdAt: input.at,
        until: input.until,
      }),
    ),
  releaseAppHold: (bundleId: BundleId, at: EpochSeconds) =>
    attempt("release hold", () => releaseRow(db, "App", bundleId, at)),
  addKeyedHold: (input: NewKeyedHold) =>
    attempt("add hold", () =>
      insertRow(db, {
        kind: input.kind,
        target: input.key,
        label: input.label,
        path: null,
        origin: input.origin,
        createdAt: input.at,
        until: input.until,
      }),
    ),
  releaseKeyedHold: (kind: KeyedHoldKind, key: string, at: EpochSeconds) =>
    attempt("release hold", () => releaseRow(db, kind, key, at)),
});
