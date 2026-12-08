// What runs took of a measurement since it was taken (domain/settled.ts): its measured actions a
// step finished Done after it, by the action's id, which a step's spec keeps (any run: one started
// from it, or the daily run).
import { and, eq, gte, inArray } from "drizzle-orm";
import { Effect, Option, Schema } from "effect";
import { DoneRow } from "../domain/measureItem.ts";
import type { MeasureSnapshotId } from "../domain/primitives.ts";
import { attempt, decodeAll, type Fx } from "./attempt.ts";
import type { Db } from "./db.ts";
import * as tables from "./schema.ts";
import * as surveyTables from "./schemaSurvey.ts";

const idOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
);

const doneSince = (db: Db, snapshot: number) => {
  const taken = db
    .select({ takenAt: tables.measureSnapshot.takenAt })
    .from(tables.measureSnapshot)
    .where(eq(tables.measureSnapshot.id, snapshot))
    .get();
  if (taken === undefined) return [];
  const ids = db
    .select({ spec: tables.step.spec })
    .from(tables.step)
    .where(and(eq(tables.step.state, "Done"), gte(tables.step.finishedAt, taken.takenAt)))
    .all()
    .flatMap(({ spec }) => Option.toArray(Option.map(idOf(spec), (one) => one.id)));
  if (ids.length === 0) return [];
  const action = surveyTables.measureAction;
  const owner = surveyTables.measureOwner;
  return db
    .select({
      driver: action.driver,
      key: action.key,
      id: action.id,
      kind: action.kind,
      frees: action.frees,
      node: action.node,
      whole: action.whole,
      category: owner.category,
    })
    .from(action)
    .innerJoin(
      owner,
      and(
        eq(owner.snapshotId, action.snapshotId),
        eq(owner.driver, action.driver),
        eq(owner.key, action.key),
      ),
    )
    .where(and(eq(action.snapshotId, snapshot), inArray(action.id, [...new Set(ids)])))
    .all();
};

const decodeDone = decodeAll(DoneRow, "read what was done since the measurement");

export const measureDoneApi = (db: Db) => ({
  doneSince: (snapshot: MeasureSnapshotId): Fx<ReadonlyArray<DoneRow>> =>
    attempt("read what was done since the measurement", () => doneSince(db, snapshot)).pipe(
      Effect.flatMap(decodeDone),
    ),
});
