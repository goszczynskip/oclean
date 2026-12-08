// What a run's steps put in the Trash, by where the Trash put each (schema.ts trashedPath).
import { and, eq, inArray, isNull } from "drizzle-orm";
import { Effect } from "effect";
import { TrashedPath } from "../domain/outcome.ts";
import type { EpochSeconds, RunId } from "../domain/primitives.ts";
import { attempt, decodeAll, type Fx } from "./attempt.ts";
import type { Db } from "./db.ts";
import * as tables from "./schema.ts";

const decodeTrashed = decodeAll(TrashedPath, "read what a run put in the Trash");

const left = (db: Db, runId: number) =>
  db
    .select({ path: tables.trashedPath.path, trashed: tables.trashedPath.trashed })
    .from(tables.trashedPath)
    .where(and(eq(tables.trashedPath.runId, runId), isNull(tables.trashedPath.emptiedAt)))
    .orderBy(tables.trashedPath.stepNo, tables.trashedPath.trashed)
    .all();

const emptied = (db: Db, runId: number, trashed: ReadonlyArray<string>, at: number) =>
  void db
    .update(tables.trashedPath)
    .set({ emptiedAt: at })
    .where(
      and(
        eq(tables.trashedPath.runId, runId),
        inArray(tables.trashedPath.trashed, [...trashed]),
        isNull(tables.trashedPath.emptiedAt),
      ),
    )
    .run();

export const trashedApi = (db: Db) => ({
  // What the run put in the Trash and has not emptied from it (nor found gone).
  runTrashed: (runId: RunId): Fx<ReadonlyArray<TrashedPath>> =>
    attempt("read what a run put in the Trash", () => left(db, runId)).pipe(
      Effect.flatMap(decodeTrashed),
    ),
  // Those of them emptied from the Trash, or found gone from it, at `at`.
  markEmptied: (runId: RunId, trashed: ReadonlyArray<string>, at: EpochSeconds): Fx<void> =>
    trashed.length === 0
      ? Effect.void
      : attempt("record what was emptied from the Trash", () => emptied(db, runId, trashed, at)),
});
