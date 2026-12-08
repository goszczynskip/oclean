import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { Schema } from "effect";
import type { MeasuredOwner } from "../domain/measureOwner.ts";
import type { OwnerAction } from "../domain/ownerAction.ts";
import { type DependencyRow, toolUsageOf } from "../domain/toolUsage.ts";
import type { StepCategory } from "../domain/step.ts";
import { NodeFacts, type OwnerNode } from "../engine/graph.ts";
import { jsonOf } from "./attempt.ts";
import type { Db, Tx } from "./db.ts";
import * as surveyTables from "./schemaSurvey.ts";

const Facts = Schema.fromJsonString(NodeFacts);
const encodeFacts = Schema.encodeSync(Facts);

interface Linked {
  readonly id: string;
  readonly parent: { readonly _tag: string; readonly id?: string } | null;
}

const underOwner = <N extends Linked>(node: N): N => ({ ...node, parent: null });

// Parents before their children, so each row's parent is there when it is
// written, and a reader meets a parent first.
const parentsFirst = <N extends Linked>(nodes: ReadonlyArray<N>): ReadonlyArray<N> => {
  const placed = new Set<string>();
  const ordered: Array<N> = [];
  let left = [...nodes];
  while (left.length > 0) {
    const ready = left.filter(
      (node) => node.parent?._tag !== "Node" || placed.has(node.parent.id ?? ""),
    );
    // What is left hangs under a node that is not there: under the owner.
    const next = ready.length > 0 ? ready : left.map((node) => underOwner(node));
    for (const node of next) placed.add(node.id);
    ordered.push(...next);
    left = left.filter((node) => !placed.has(node.id));
  }
  return ordered;
};

const nodeRow = (node: OwnerNode) => ({
  id: node.id,
  parent: node.parent?._tag === "Node" ? node.parent.id : null,
  parentPath: node.parent?._tag === "At" ? node.parent.path : null,
  parentPresent: node.parent?._tag === "At" ? node.parent.present : null,
  label: node.label,
  facts: encodeFacts(node.facts),
});

const actionRow = (action: OwnerAction) => {
  const { node, ...rest } = action;
  return { ...rest, node: node?.id ?? null, whole: node?.whole ?? false };
};

export const insertOwner = (db: Tx, id: number, owner: MeasuredOwner) => {
  const { claims, actions, nodes, ...fields } = owner;
  const at = { snapshotId: id, driver: owner.driver, key: owner.key };
  db.insert(surveyTables.measureOwner)
    .values({ snapshotId: id, ...fields })
    .run();
  const known = new Set(nodes.map((node) => node.id as string));
  for (const node of parentsFirst(nodes)) {
    db.insert(surveyTables.measureNode)
      .values({ ...at, ...nodeRow(node) })
      .run();
  }
  for (const claim of claims) {
    const node = claim.node !== null && known.has(claim.node) ? claim.node : null;
    db.insert(surveyTables.measureClaim)
      .values({ ...at, ...claim, node })
      .run();
  }
  for (const action of actions) {
    const placed =
      action.node !== null && known.has(action.node.id) ? action : { ...action, node: null };
    db.insert(surveyTables.measureAction)
      .values({ ...at, ...actionRow(placed) })
      .run();
  }
};

const inCategory = (snapshot: number, category: StepCategory) =>
  and(
    eq(surveyTables.measureOwner.snapshotId, snapshot),
    eq(surveyTables.measureOwner.category, category),
  );

const ownerJoin = (table: typeof surveyTables.measureAction | typeof surveyTables.measureNode) =>
  and(
    eq(surveyTables.measureOwner.snapshotId, table.snapshotId),
    eq(surveyTables.measureOwner.driver, table.driver),
    eq(surveyTables.measureOwner.key, table.key),
  );

// The category's owners' actions, by item key; driver and key are kept:
// decoding the stored items drops what it does not name.
export const actionsOf = (db: Db, snapshot: number, category: StepCategory) => {
  const { snapshotId: _snapshot, ...columns } = getTableColumns(surveyTables.measureAction);
  return db
    .select(columns)
    .from(surveyTables.measureAction)
    .innerJoin(surveyTables.measureOwner, ownerJoin(surveyTables.measureAction))
    .where(inCategory(snapshot, category))
    .all()
    .map((row) => storedAction(row));
};

const storedAction = <
  R extends { node: string | null; whole: boolean; driver: string; key: string },
>(
  row: R,
) => {
  const { node, whole, ...rest } = row;
  return {
    ...rest,
    node: node === null ? null : { id: node, whole },
    owner: `${row.driver}/${row.key}`,
  };
};

export const parentOf = (row: typeof surveyTables.measureNode.$inferSelect) => {
  if (row.parent !== null) return { _tag: "Node", id: row.parent };
  if (row.parentPath !== null) {
    return { _tag: "At", path: row.parentPath, present: row.parentPresent === true };
  }
  return null;
};

const RESIDUAL = "residual";

// What holds a path in the measurement: the deepest claim at or above it of
// any owner but the residual (engine/graph.ts holderOf), with its node.
const holderAt = (db: Db, snapshot: number, path: string) => {
  const claim = surveyTables.measureClaim;
  const found = db
    .select({ driver: claim.driver, key: claim.key, node: claim.node })
    .from(claim)
    .where(
      and(
        eq(claim.snapshotId, snapshot),
        sql`${claim.driver} != ${RESIDUAL}`,
        sql`(${claim.path} = ${path} OR substr(${path}, 1, length(${claim.path}) + 1) = ${claim.path} || '/')`,
      ),
    )
    .orderBy(sql`length(${claim.path}) DESC`)
    .limit(1)
    .get();
  return found ?? null;
};

// The category's owners' graphs, by item key, as stored (decoded with the
// items); a node hanging under a path names what holds it now.
export const nodesOf = (db: Db, snapshot: number, category: StepCategory) => {
  const rows = db
    .select(getTableColumns(surveyTables.measureNode))
    .from(surveyTables.measureNode)
    .innerJoin(surveyTables.measureOwner, ownerJoin(surveyTables.measureNode))
    .where(inCategory(snapshot, category))
    .all()
    .map((row) => ({
      owner: `${row.driver}/${row.key}`,
      id: row.id,
      parent: parentOf(row),
      label: row.label,
      facts: jsonOf(row.facts),
      holder: row.parentPath === null ? null : holderAt(db, snapshot, row.parentPath),
    }));
  return [...Map.groupBy(rows, (row) => row.owner).values()].flatMap((mine) => parentsFirst(mine));
};

const DependencyFacts = Schema.Struct({
  _tag: Schema.Literal("Dependencies"),
  tool: Schema.String,
});
const decodeDependency = Schema.decodeUnknownOption(Schema.fromJsonString(DependencyFacts));

// Which tools made the measurement's dependencies, and how idly they are used.
export const toolsOf = (db: Db, snapshot: number) => {
  const node = surveyTables.measureNode;
  const action = surveyTables.measureAction;
  const rows = db
    .select({
      key: node.key,
      facts: node.facts,
      due: sql<number | null>`max(${action.due})`,
    })
    .from(node)
    .leftJoin(
      action,
      and(
        eq(action.snapshotId, node.snapshotId),
        eq(action.driver, node.driver),
        eq(action.key, node.key),
        eq(action.node, node.id),
      ),
    )
    .where(
      and(
        eq(node.snapshotId, snapshot),
        sql`json_extract(${node.facts}, '$._tag') = 'Dependencies'`,
      ),
    )
    .groupBy(node.driver, node.key, node.id)
    .all();
  const used = rows.flatMap((row): ReadonlyArray<DependencyRow> => {
    const facts = decodeDependency(row.facts);
    return facts._tag === "None"
      ? []
      : [{ owner: row.key, tool: facts.value.tool, idle: row.due === 1 }];
  });
  return toolUsageOf(used);
};
