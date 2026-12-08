// The state machine and the database agree: every move the machine makes, for
// every kind, decision and reason, is a row the migrated database accepts, as
// the store writes it (an update with a compare-and-set on the state). And
// the database refuses a decision where the machine never puts one.
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { Result } from "effect";
import {
  decidedOtherwiseStates,
  type EventTag,
  initialState,
  type StepEvent,
  transition,
  transitions,
} from "../src/domain/machine.ts";
import { EpochSeconds, RunId, StepNo } from "../src/domain/primitives.ts";
import {
  decisions,
  measured,
  reported,
  type StepKind,
  stepKinds,
  type StepState,
} from "../src/domain/step.ts";
import { processBlocker } from "../src/domain/blocker.ts";
import { updateState } from "../src/store/runs.ts";
import { stateColumns } from "../src/store/rows.ts";
import * as tables from "../src/store/schema.ts";

const at = EpochSeconds.make(1000);
// Every kind of step.
const kinds: ReadonlyArray<StepKind> = [...stepKinds.automatic, ...stepKinds.consent];

// Every event the machine knows, with every value its payload can take that
// the step table stores.
const eventsOf: Record<EventTag, ReadonlyArray<StepEvent>> = {
  approve: decisions.map((decision) => ({
    _tag: "approve",
    approval: { at, discardChanges: false, decision },
  })),
  revoke: [{ _tag: "revoke" }],
  verify: [{ _tag: "verify" }],
  requeue: [{ _tag: "requeue" }],
  retry: [{ _tag: "retry" }],
  start: [{ _tag: "start", at }],
  succeed: [
    { _tag: "succeed", at, outcome: { freed: null, note: null } },
    { _tag: "succeed", at, outcome: { freed: measured(10), note: "gone" } },
    { _tag: "succeed", at, outcome: { freed: reported(10), note: null } },
  ],
  fail: [{ _tag: "fail", at, error: "boom" }],
  invalidate: [{ _tag: "invalidate", at, reason: "superseded by r9" }],
  hold: [{ _tag: "hold", reason: "Xcode is running", blocker: processBlocker("Xcode") }],
  withdraw: (["Kept", "Aborted", "Postponed"] as const).map((reason) => ({
    _tag: "withdraw",
    at,
    reason,
  })),
};
const allEvents = Object.values(eventsOf).flat();

interface Move {
  readonly kind: StepKind;
  readonly from: StepState;
  readonly to: StepState;
}

// Every move the machine makes from the states a run starts its steps in,
// explored until no new state appears.
const movesOf = (kind: StepKind): ReadonlyArray<Move> => {
  const seen = new Set<string>();
  const moves: Array<Move> = [];
  const queue = [initialState(kind, false), initialState(kind, true)];
  for (let from = queue.shift(); from !== undefined; from = queue.shift()) {
    const key = JSON.stringify(from);
    if (seen.has(key)) continue;
    seen.add(key);
    for (const event of allEvents) {
      const next = transition(kind, from, event, {
        action: null,
        destructive: false,
        losesChanges: false,
      });
      if (Result.isFailure(next)) continue;
      moves.push({ kind, from, to: next.success });
      queue.push(next.success);
    }
  }
  return moves;
};

const migratedDb = () => {
  const sqlite = new Database(":memory:");
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: join(import.meta.dirname, "../drizzle") });
  const run = db.insert(tables.run).values({ createdAt: 1 }).returning().get();
  return { sqlite, db, runId: RunId.make(run.id) };
};

// Writes `move` as the store does: the step in its old state, then the update.
const store = (target: ReturnType<typeof migratedDb>, move: Move, no: number) => {
  const key = { runId: target.runId, no: StepNo.make(no) };
  target.db
    .insert(tables.step)
    .values({
      ...key,
      kind: move.kind,
      subject: "/Users/test/x",
      spec: "{}",
      ...stateColumns(move.from),
    })
    .run();
  return updateState(target.db, key, move.from._tag, stateColumns(move.to));
};

const labelOf = (move: Move, why: string) =>
  `${move.kind}: ${JSON.stringify(move.from)} → ${JSON.stringify(move.to)}: ${why}`;

const pairsOf = (from: string, row: Readonly<Record<string, string>>) =>
  Object.values(row).map((to) => `${from}→${to}`);

describe("the machine and the database agree", () => {
  test("every move the machine makes passes the database's CHECKs", () => {
    const target = migratedDb();
    const moves = kinds.flatMap((kind) => movesOf(kind));
    const refused = moves.flatMap((move, index) => {
      try {
        return store(target, move, index + 1) ? [] : [labelOf(move, "not moved")];
      } catch (error) {
        return [labelOf(move, String(error))];
      }
    });
    assert.deepEqual(refused, []);
    // Every transition of the table is among them, and a kept or put-off
    // decision is superseded with its decision.
    const made = new Set(moves.map((move) => `${move.from._tag}→${move.to._tag}`));
    const table = Object.entries(transitions).flatMap(([from, row]) => pairsOf(from, row));
    assert.deepEqual(
      table.filter((pair) => !made.has(pair)),
      [],
    );
    const superseded = moves.find(
      (move) =>
        move.to._tag === "Invalidated" &&
        move.from._tag === "Approved" &&
        move.from.approval.decision === "Later",
    );
    assert.equal(
      superseded?.to._tag === "Invalidated" && superseded.to.approval?.decision,
      "Later",
    );
    target.sqlite.close();
  });

  test("a decision other than the Trash is refused where the machine never puts one", () => {
    const target = migratedDb();
    const acted = ["Executing", "Done", "Failed"] as const;
    assert.deepEqual(
      acted.filter((state) => decidedOtherwiseStates.includes(state)),
      [],
    );
    const insert = (state: string) =>
      target.sqlite
        .prepare(
          "INSERT INTO step (run_id, no, kind, subject, spec, state, approved_at, decision, started_at, finished_at, detail)" +
            " VALUES (?, 1, 'DriverAction', '/x', '{}', ?, 1, 'Keep30', 1, 2, 'boom')",
        )
        .run(target.runId, state);
    assert.throws(() => insert("Failed"), /step_decision/);
    target.sqlite.close();
  });
});
