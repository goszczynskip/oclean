import { and, eq, getTableColumns, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { MeasuredActs, MeasuredOwnerActs } from "../domain/measuredActs.ts";
import type { MeasureSnapshotId } from "../domain/primitives.ts";
import { attempt, decodeAll, decoded, type Fx, jsonOf } from "./attempt.ts";
import { parentOf } from "./measureOwners.ts";
import type { Db } from "./db.ts";
import * as tables from "./schema.ts";
import * as surveyTables from "./schemaSurvey.ts";

const snapshotRow = (db: Db, id: number) =>
  db
    .select({
      id: tables.measureSnapshot.id,
      takenAt: tables.measureSnapshot.takenAt,
      machine: tables.measureSnapshot.machineId,
      configRevision: tables.measureSnapshot.configRevisionId,
    })
    .from(tables.measureSnapshot)
    .where(eq(tables.measureSnapshot.id, id))
    .get();

const actionRows = (db: Db, snapshot: number, ids: ReadonlyArray<string>) => {
  const action = surveyTables.measureAction;
  const owner = surveyTables.measureOwner;
  const { snapshotId: _snapshot, driver: _driver, key: _key, ...columns } = getTableColumns(action);
  return db
    .select({ ...columns, driver: owner.driver, key: owner.key, label: owner.label })
    .from(action)
    .innerJoin(
      owner,
      and(
        eq(owner.snapshotId, action.snapshotId),
        eq(owner.driver, action.driver),
        eq(owner.key, action.key),
      ),
    )
    .where(and(eq(action.snapshotId, snapshot), inArray(action.id, [...ids])))
    .all()
    .map(({ driver, key, label, node, whole, ...rest }) =>
      Object.assign(rest, {
        owner: { driver, key, label },
        node: node === null ? null : { id: node, whole },
      }),
    );
};

const read = (db: Db, snapshot: number, ids: ReadonlyArray<string>) => {
  const found = snapshotRow(db, snapshot);
  if (found === undefined) return null;
  return { snapshot: found, actions: ids.length === 0 ? [] : actionRows(db, snapshot, ids) };
};

const decode = decoded(MeasuredActs, "read measured actions");

// The owners named by item key, or holding one of the actions named by id.
const namedOwners = (
  db: Db,
  snapshot: number,
  keys: ReadonlyArray<string>,
  ids: ReadonlyArray<string>,
) => {
  const action = surveyTables.measureAction;
  const holding =
    ids.length === 0
      ? []
      : db
          .selectDistinct({ driver: action.driver, key: action.key })
          .from(action)
          .where(and(eq(action.snapshotId, snapshot), inArray(action.id, [...ids])))
          .all();
  const byKey = keys.flatMap((itemKey) => {
    const slash = itemKey.indexOf("/");
    return slash <= 0 ? [] : [{ driver: itemKey.slice(0, slash), key: itemKey.slice(slash + 1) }];
  });
  const all = new Map([...holding, ...byKey].map((one) => [`${one.driver}/${one.key}`, one]));
  return [...all.values()];
};

const ownerActs = (db: Db, snapshot: number, owner: { driver: string; key: string }) => {
  const action = surveyTables.measureAction;
  const node = surveyTables.measureNode;
  const { snapshotId: _snapshot, driver: _driver, key: _key, ...columns } = getTableColumns(action);
  const at = (table: typeof action | typeof node) =>
    and(eq(table.snapshotId, snapshot), eq(table.driver, owner.driver), eq(table.key, owner.key));
  const actions = db
    .select(columns)
    .from(action)
    .where(at(action))
    .all()
    .map(({ node: id, whole, ...rest }) =>
      Object.assign(rest, { node: id === null ? null : { id, whole } }),
    );
  const nodes = db
    .select()
    .from(node)
    .where(at(node))
    .all()
    .map((row) => ({
      id: row.id,
      parent: parentOf(row),
      label: row.label,
      facts: jsonOf(row.facts),
    }));
  return { key: `${owner.driver}/${owner.key}`, driver: owner.driver, actions, nodes };
};

const decodeOwners = decodeAll(MeasuredOwnerActs, "read measured owners");

export const measureActsApi = (db: Db) => ({
  measuredActs: (
    snapshot: MeasureSnapshotId,
    ids: ReadonlyArray<string>,
  ): Fx<MeasuredActs | null> =>
    attempt("read measured actions", () => read(db, snapshot, ids)).pipe(
      Effect.flatMap((row) => (row === null ? Effect.succeed(null) : decode(row))),
    ),
  // The owners a selection names (by item key, or by one of their actions'
  // ids), each with every action and its graph.
  measuredOwnerActs: (
    snapshot: MeasureSnapshotId,
    named: { readonly owners: ReadonlyArray<string>; readonly actions: ReadonlyArray<string> },
  ): Fx<ReadonlyArray<MeasuredOwnerActs>> =>
    attempt("read measured owners", () =>
      namedOwners(db, snapshot, named.owners, named.actions).map((owner) =>
        ownerActs(db, snapshot, owner),
      ),
    ).pipe(Effect.flatMap(decodeOwners)),
});
