import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { Schema } from "effect";
import { StepCategory } from "../domain/step.ts";
import type { Fx } from "./attempt.ts";
import { attempt } from "./attempt.ts";
import type { Db } from "./db.ts";
import * as tables from "./schema.ts";
import * as surveyTables from "./schemaSurvey.ts";

const newestId = (db: Db) =>
  db
    .select({ id: tables.measureSnapshot.id })
    .from(tables.measureSnapshot)
    .orderBy(desc(tables.measureSnapshot.id))
    .limit(1)
    .get()?.id;

// For each of these paths an owner of the newest measurement claims, that
// owner's app bundle (its claim ending in .app): an app's own bundle, or the
// bundle of the app whose folder it is (a measured item's path is its
// largest claim, its caches often).
const bundlesKnown = (db: Db, paths: ReadonlyArray<string>) => {
  const newest = newestId(db);
  if (newest === undefined || paths.length === 0) return [];
  const claim = surveyTables.measureClaim;
  const holders = db
    .select({ path: claim.path, driver: claim.driver, key: claim.key })
    .from(claim)
    .where(and(eq(claim.snapshotId, newest), inArray(claim.path, [...paths])))
    .all();
  return holders.flatMap((held) => {
    const bundle = db
      .select({ path: claim.path })
      .from(claim)
      .where(
        and(
          eq(claim.snapshotId, newest),
          eq(claim.driver, held.driver),
          eq(claim.key, held.key),
          sql`${claim.path} LIKE '%.app'`,
        ),
      )
      .orderBy(claim.path)
      .limit(1)
      .get();
    return bundle === undefined ? [] : [{ path: held.path, bundle: bundle.path }];
  });
};

// The newest measurement's owners of these item keys: what it calls them, their category and
// where their item is (an app's bundle).
const decodeCategory = Schema.decodeUnknownSync(StepCategory);

const ownersNamed = (db: Db, keys: ReadonlyArray<string>) => {
  const newest = newestId(db);
  if (newest === undefined || keys.length === 0) return [];
  const owner = surveyTables.measureOwner;
  const wanted = new Set(keys);
  const paths = new Map(
    db
      .select({ key: tables.measureItem.key, path: tables.measureItem.path })
      .from(tables.measureItem)
      .where(eq(tables.measureItem.snapshotId, newest))
      .all()
      .map((row) => [row.key, row.path] as const),
  );
  return db
    .select({ driver: owner.driver, key: owner.key, label: owner.label, category: owner.category })
    .from(owner)
    .where(eq(owner.snapshotId, newest))
    .all()
    .map((row) => {
      const key = `${row.driver}/${row.key}`;
      return {
        key,
        label: row.label,
        category: decodeCategory(row.category),
        path: paths.get(key) ?? null,
      };
    })
    .filter((row) => wanted.has(row.key));
};

export const measureLookupsApi = (db: Db) => ({
  latestOwners: (
    keys: ReadonlyArray<string>,
  ): Fx<
    ReadonlyArray<{
      readonly key: string;
      readonly label: string;
      readonly category: StepCategory;
      readonly path: string | null;
    }>
  > => attempt("read measured owners", () => ownersNamed(db, keys)),
  knownBundles: (
    paths: ReadonlyArray<string>,
  ): Fx<ReadonlyArray<{ readonly path: string; readonly bundle: string }>> =>
    attempt("read known bundles", () => bundlesKnown(db, paths)),
});
