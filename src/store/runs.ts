import { and, desc, eq, inArray, isNull, lt, max, sql } from "drizzle-orm";
import { Effect, Option, Result } from "effect";
import type { MachineIdentity } from "../domain/machineIdentity.ts";
import {
  type IllegalTransition,
  initialState,
  type StepEvent,
  traitsOf,
  transition,
} from "../domain/machine.ts";
import {
  type ConfigRevisionId,
  EpochSeconds,
  type RunId,
  type StepNo,
} from "../domain/primitives.ts";
import { RunRecord, type RunScope } from "../domain/records.ts";
import type { PlannedStep, StateTag, Step, StepState } from "../domain/step.ts";
import { StepChanged, type StoreError } from "../errors.ts";
import { attempt, decoded } from "./attempt.ts";
import { type Db, machineOf, recordMachine, type Tx } from "./db.ts";
import { specColumns, stateColumns, type StateColumns, stepOf } from "./rows.ts";
import * as tables from "./schema.ts";

export interface NewRun {
  readonly createdAt: number;
  readonly scope: RunScope;
  readonly session: string | null;
  // The config the run is planned on.
  readonly configRevisionId: ConfigRevisionId | null;
  readonly steps: ReadonlyArray<PlannedStep>;
  // The machine it runs on, recorded once.
  readonly machine?: MachineIdentity | null;
  // The measurement the owner chose its steps in. Then every step waits for
  // the owner, the automatic ones too.
  readonly snapshot?: number | null;
}

const insertRun = (db: Db, input: NewRun): number =>
  db.transaction((tx) => {
    const machine = input.machine ?? null;
    const fromMeasure = (input.snapshot ?? null) !== null;
    if (machine !== null) recordMachine(tx, machine, input.createdAt);
    const created = tx
      .insert(tables.run)
      .values({
        createdAt: input.createdAt,
        ...scopeColumns(input.scope),
        session: input.session,
        configRevisionId: input.configRevisionId,
        machineId: machine?.id ?? null,
        snapshotId: input.snapshot ?? null,
      })
      .returning({ id: tables.run.id })
      .get();
    input.steps.forEach((planned, index) => {
      tx.insert(tables.step)
        .values({
          runId: created.id,
          no: index + 1,
          ...specColumns(planned),
          ...stateColumns(initialState(planned.spec._tag, fromMeasure)),
        })
        .run();
    });
    return created.id;
  });

const scopeColumns = (scope: RunScope) => ({
  scopeKind: scope._tag,
  scope: scope._tag === "All" ? null : scope.path,
});

// The scope as the row stores it, for Schema to check.
const scopeOf = (row: { readonly scopeKind: string; readonly scope: string | null }) =>
  row.scope === null ? { _tag: row.scopeKind } : { _tag: row.scopeKind, path: row.scope };

// The newest run of each scope: the only ones that can still be continued.
const newestRunIdsPerScope = (db: Db): ReadonlyArray<number> =>
  db
    .select({ id: max(tables.run.id) })
    .from(tables.run)
    .groupBy(tables.run.scopeKind, tables.run.scope)
    .all()
    .flatMap((row) => (row.id === null ? [] : [row.id]));

const newestRunIdOfScope = (db: Db, scope: RunScope): number | undefined => {
  const columns = scopeColumns(scope);
  const path =
    columns.scope === null ? isNull(tables.run.scope) : eq(tables.run.scope, columns.scope);
  return (
    db
      .select({ id: max(tables.run.id) })
      .from(tables.run)
      .where(and(eq(tables.run.scopeKind, columns.scopeKind), path))
      .get()?.id ?? undefined
  );
};

const latestRunId = (db: Db): number | undefined =>
  db
    .select({ id: max(tables.run.id) })
    .from(tables.run)
    .get()?.id ?? undefined;

const runRow = (db: Db, id: number) =>
  db.select().from(tables.run).where(eq(tables.run.id, id)).get();

const runRows = (db: Db, limit: number) =>
  db.select().from(tables.run).orderBy(desc(tables.run.id)).limit(limit).all();

const stepRows = (db: Db, runId: number) =>
  db.select().from(tables.step).where(eq(tables.step.runId, runId)).orderBy(tables.step.no).all();

const stepRowsIn = (db: Db, states: ReadonlyArray<StepState["_tag"]>) =>
  db
    .select()
    .from(tables.step)
    .where(inArray(tables.step.state, [...states]))
    .all();

// Moves a step only if it is still in `from`: a compare-and-set, so two writers
// cannot both move the same step. Returns whether it moved.
export const updateState = (
  db: Db | Tx,
  key: { readonly runId: RunId; readonly no: StepNo },
  from: StepState["_tag"],
  to: StateColumns,
): boolean =>
  db
    .update(tables.step)
    .set(to)
    .where(
      and(
        eq(tables.step.runId, key.runId),
        eq(tables.step.no, key.no),
        eq(tables.step.state, from),
      ),
    )
    .run().changes === 1;

// Whether a run before `runId` already proposed this very step.
const proposedBefore = (db: Db, runId: number, planned: PlannedStep): boolean => {
  const { kind, subject, spec } = specColumns(planned);
  const found = db
    .select({ runId: tables.step.runId })
    .from(tables.step)
    .where(
      and(
        lt(tables.step.runId, runId),
        eq(tables.step.kind, kind),
        eq(tables.step.subject, subject),
        eq(tables.step.spec, spec),
      ),
    )
    .limit(1)
    .get();
  return found !== undefined;
};

// A repository's git gc steps: the repos driver's chore, its kind in its
// spec.
const lastGcRows = (db: Db) =>
  db
    .select({ repo: tables.step.subject, at: max(tables.step.finishedAt) })
    .from(tables.step)
    .where(
      and(
        eq(sql`json_extract(${tables.step.spec}, '$.kind')`, "GitGc"),
        eq(tables.step.state, "Done"),
      ),
    )
    .groupBy(tables.step.subject)
    .all();

// Pauses or resumes a run; whether it was there.
const setRunPaused = (db: Db, id: number, paused: boolean): boolean =>
  db
    .update(tables.run)
    .set({ paused: paused ? 1 : 0 })
    .where(eq(tables.run.id, id))
    .run().changes === 1;

const moveWith =
  (db: Db) =>
  (
    step: Step,
    event: StepEvent,
  ): Effect.Effect<Step, StoreError | IllegalTransition | StepChanged> =>
    Effect.gen(function* () {
      const next = transition(step.spec._tag, step.state, event, traitsOf(step.spec));
      if (Result.isFailure(next)) return yield* next.failure;
      const key = { runId: step.runId, no: step.no };
      const trashed = event._tag === "succeed" ? (event.outcome.trashed ?? []) : [];
      const moved = yield* attempt("move step", () =>
        db.transaction((tx) => {
          const done = updateState(tx, key, step.state._tag, stateColumns(next.success));
          for (const one of done ? trashed : []) {
            tx.insert(tables.trashedPath)
              .values({ runId: step.runId, stepNo: step.no, ...one })
              .onConflictDoNothing()
              .run();
          }
          return done;
        }),
      );
      if (!moved) return yield* new StepChanged({ step: `r${step.runId}/s${step.no}` });
      return { ...step, state: next.success };
    });

type RunRow = typeof tables.run.$inferSelect;

const runOf = (db: Db) => (row: RunRow) =>
  decoded(
    RunRecord,
    "read run",
  )({
    id: row.id,
    createdAt: row.createdAt,
    scope: scopeOf(row),
    session: row.session,
    configRevisionId: row.configRevisionId,
    machine: machineOf(db, row.machineId),
    snapshot: row.snapshotId,
    paused: row.paused === 1,
  });

export const runsApi = (db: Db) => ({
  createRun: (input: NewRun) =>
    attempt("create run", () => insertRun(db, input)).pipe(Effect.map((id) => id as RunId)),
  latestRunId: attempt("latest run", () =>
    Option.fromNullishOr(latestRunId(db) as RunId | undefined),
  ),
  newestRunIds: attempt("newest runs", () => newestRunIdsPerScope(db).map((id) => id as RunId)),
  newestRunIdOf: (scope: RunScope) =>
    attempt("newest run", () =>
      Option.fromNullishOr(newestRunIdOfScope(db, scope) as RunId | undefined),
    ),
  run: (id: RunId) =>
    attempt("read run", () => runRow(db, id)).pipe(
      Effect.flatMap((row) =>
        row === undefined ? Effect.succeedNone : runOf(db)(row).pipe(Effect.asSome),
      ),
    ),
  recentRuns: (limit: number) =>
    attempt("read runs", () => runRows(db, limit)).pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, runOf(db))),
    ),
  steps: (runId: RunId) =>
    attempt("read steps", () => stepRows(db, runId)).pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, (row) => stepOf(row))),
    ),
  stepsIn: (states: ReadonlyArray<StateTag>) =>
    attempt("read steps", () => stepRowsIn(db, states)).pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, (row) => stepOf(row))),
    ),
  move: moveWith(db),
  setPaused: (id: RunId, paused: boolean) =>
    attempt("pause run", () => void setRunPaused(db, id, paused)),
  proposedBefore: (runId: RunId, planned: PlannedStep) =>
    attempt("read proposals", () => proposedBefore(db, runId, planned)),
  lastGc: attempt("read gc", () => lastGcRows(db)).pipe(
    Effect.map(
      (rows): ReadonlyMap<string, EpochSeconds> =>
        new Map(
          rows.flatMap((row) => (row.at === null ? [] : [[row.repo, EpochSeconds.make(row.at)]])),
        ),
    ),
  ),
});
