// The store on a real SQLite database: what it keeps, what it derives, and the
// rows its constraints refuse even when written past the state machine.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { ALL } from "../src/domain/records.ts";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { Effect, Exit, Option } from "effect";
import {
  AbsolutePath,
  BundleId,
  Bytes,
  EpochSeconds,
  Sha256Hex,
} from "../src/domain/primitives.ts";
import { ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { processBlocker } from "../src/domain/blocker.ts";
import { noOutcome, type PlannedStep } from "../src/domain/step.ts";
import { Store } from "../src/store/Store.ts";
import { inStore } from "./support/store.ts";

const at = (n: number) => EpochSeconds.make(n);
const repo = AbsolutePath.make("/Users/test/Workspace/a");
const repos = DriverId.make("repos");

// The repos driver's step on `repo`: a chore that runs at once, or an action
// that waits for consent.
const reposStep = (tag: "DriverChore" | "DriverAction", kind: string): PlannedStep => ({
  subject: repo,
  spec: {
    _tag: tag,
    driver: repos,
    kind: ActionKind.make(kind),
    owner: { driver: repos, key: OwnerKey.make(repo), label: "a" },
    targets: [repo],
    effect: { _tag: "Trash", paths: [repo] },
    risk: "Low",
    regenerates: "Rebuilt",
    frees: { _tag: "Known", bytes: Bytes.make(5) },
    guards: [],
    facts: null,
    why: "idle",
  },
});
const gc = reposStep("DriverChore", "GitGc");
const trash = reposStep("DriverAction", "TrashRepo");

const archive = (file: string) => ({
  file: AbsolutePath.make(file),
  repo,
  sha256: Sha256Hex.make("b".repeat(64)),
  bytes: Bytes.make(1),
  createdAt: at(1),
  origin: { _tag: "Import" } as const,
});

// A run made and one of its steps moved: writes for a transaction to undo.
const writeThenRefuse = (
  store: Store["Service"],
  newRun: Parameters<Store["Service"]["createRun"]>[0],
) =>
  Effect.gen(function* () {
    const id = yield* store.createRun(newRun);
    const [step] = yield* store.steps(id);
    if (step === undefined) return;
    yield* store.move(step, { _tag: "withdraw", at: at(2), reason: "Kept" });
  });

describe("store", () => {
  test("a run's steps come back as planned, in their first state", async () => {
    const steps = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        const id = yield* store.createRun({
          createdAt: 1,
          scope: ALL,
          session: null,
          configRevisionId: null,
          steps: [gc, trash],
        });
        return yield* store.steps(id);
      }),
    );
    assert.deepEqual(
      steps.map((step) => [step.no, step.spec, step.state._tag]),
      [
        [1, gc.spec, "Pending"],
        [2, trash.spec, "Proposed"],
      ],
    );
  });

  test("atomically: a failure undoes every write made in it, success keeps them", async () => {
    const newRun = {
      createdAt: 1,
      scope: ALL,
      session: null,
      configRevisionId: null,
      steps: [trash],
    };
    const found = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        const failed = yield* Effect.exit(
          store.atomically(Effect.andThen(writeThenRefuse(store, newRun), Effect.fail("refused"))),
        );
        const afterFailure = yield* store.latestRunId;
        const kept = yield* store.atomically(store.createRun(newRun));
        return { failed, afterFailure, kept, latest: yield* store.latestRunId };
      }),
    );
    assert.ok(Exit.isFailure(found.failed));
    assert.ok(Option.isNone(found.afterFailure));
    assert.deepEqual(found.latest, Option.some(found.kept));
  });

  test("two writers moving the same step: the second one is told it changed", async () => {
    const outcome = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        const id = yield* store.createRun({
          createdAt: 1,
          scope: ALL,
          session: null,
          configRevisionId: null,
          steps: [trash],
        });
        const [step] = yield* store.steps(id);
        if (step === undefined) return assert.fail("no step");
        yield* store.move(step, { _tag: "withdraw", at: at(2), reason: "Kept" });
        return yield* Effect.exit(
          store.move(step, {
            _tag: "approve",
            approval: { at: at(3), discardChanges: false, decision: "Trash" },
          }),
        );
      }),
    );
    assert.ok(Exit.isFailure(outcome));
    assert.match(String(outcome.cause), /StepChanged/);
  });

  test("the last git gc of a repository is derived from its done GitGc steps", async () => {
    const lastGc = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        for (const time of [100, 200]) {
          const id = yield* store.createRun({
            createdAt: time,
            scope: ALL,
            session: null,
            configRevisionId: null,
            steps: [gc],
          });
          const [step] = yield* store.steps(id);
          if (step === undefined) return assert.fail("no step");
          const started = yield* store.move(step, { _tag: "start", at: at(time) });
          yield* store.move(started, { _tag: "succeed", at: at(time + 1), outcome: noOutcome });
        }
        return yield* store.lastGc;
      }),
    );
    assert.equal(lastGc.get(repo), 201);
  });

  test("a new hold replaces the old one, and an expired hold is not active", async () => {
    const holds = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        yield* store.addRepoHold(repo, "Cli", at(10), at(20));
        yield* store.addRepoHold(repo, "Decision", at(11), null);
        const other = AbsolutePath.make("/Users/test/Workspace/b");
        yield* store.addRepoHold(other, "Cli", at(10), at(15));
        return yield* store.activeHolds(at(16));
      }),
    );
    assert.deepEqual(holds, [
      { _tag: "Repo", path: repo, origin: "Decision", createdAt: 11, until: null },
    ]);
  });

  test("a repository and an app are held apart, and each is released on its own", async () => {
    const figma = BundleId.make("com.figma.Desktop");
    const held = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        yield* store.addRepoHold(repo, "Cli", at(10), null);
        yield* store.addAppHold({
          bundleId: figma,
          label: "Figma",
          path: AbsolutePath.make("/Applications/Figma.app"),
          origin: "Gui",
          at: at(10),
          until: at(100),
        });
        const both = yield* store.activeHolds(at(11));
        const releasedApp = yield* store.releaseAppHold(figma, at(12));
        const again = yield* store.releaseAppHold(figma, at(13));
        return { both, releasedApp, again, left: yield* store.activeHolds(at(14)) };
      }),
    );
    assert.deepEqual(held.both, [
      { _tag: "Repo", path: repo, origin: "Cli", createdAt: 10, until: null },
      {
        _tag: "App",
        bundleId: figma,
        label: "Figma",
        path: "/Applications/Figma.app",
        origin: "Gui",
        createdAt: 10,
        until: 100,
      },
    ]);
    assert.equal(held.releasedApp, true);
    assert.equal(held.again, false, "a released hold is not released twice");
    assert.deepEqual(
      held.left.map((hold) => hold._tag),
      ["Repo"],
    );
  });

  test("a repository has at most one archive on disk", async () => {
    const result = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        yield* store.addArchive(archive("/a1.tar.zst"));
        const second = yield* Effect.exit(store.addArchive(archive("/a2.tar.zst")));
        yield* store.deleteArchive(AbsolutePath.make("/a1.tar.zst"), at(2));
        yield* store.addArchive(archive("/a2.tar.zst"));
        const present = yield* store.presentArchives;
        return { second, present: Option.fromNullishOr(present.get(repo)?.file) };
      }),
    );
    assert.ok(Exit.isFailure(result.second));
    assert.deepEqual(result.present, Option.some("/a2.tar.zst"));
  });
});

describe("hold table constraints", () => {
  const sqlite = new Database(":memory:");
  migrate(drizzle(sqlite), { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
  const insert = (columns: Record<string, string | number | null>) => {
    const row = {
      kind: "App",
      target: "com.figma.Desktop",
      origin: "Cli",
      created_at: 10,
      ...columns,
    };
    const names = Object.keys(row);
    sqlite
      .prepare(
        `INSERT INTO hold (${names.join(", ")}) VALUES (${names.map((n) => `@${n}`).join(", ")})`,
      )
      .run(row);
  };

  test("refuses an unknown kind, an unknown origin and an end before the start", () => {
    assert.throws(() => insert({ kind: "Nothing" }), /CHECK constraint failed/);
    assert.throws(() => insert({ origin: "Cron" }), /CHECK constraint failed/);
    assert.throws(() => insert({ until: 5 }), /CHECK constraint failed/);
  });

  test("refuses a second unreleased hold on the same target, not on a released one", () => {
    insert({});
    assert.throws(() => insert({}), /UNIQUE constraint failed/);
    assert.doesNotThrow(() => insert({ kind: "Repo", target: "com.figma.Desktop" }));
    sqlite.prepare("UPDATE hold SET released_at = 11 WHERE kind = 'App'").run();
    assert.doesNotThrow(() => insert({}));
  });
});

// What freed bytes say of how they are known, a blocker, and a step being
// verified (0019): where each may be, and where not.
type Row = readonly [string, Record<string, string | number | null>];

const refusedSince0019: ReadonlyArray<Row> = [
  [
    "freed bytes without how it knows",
    { kind: "DriverChore", state: "Done", started_at: 1, finished_at: 2, freed_bytes: 5 },
  ],
  [
    "how it knows without freed bytes",
    { kind: "DriverChore", state: "Done", started_at: 1, finished_at: 2, freed_by: "Measured" },
  ],
  [
    "freed bytes known some other way",
    {
      kind: "DriverChore",
      state: "Done",
      started_at: 1,
      finished_at: 2,
      freed_bytes: 5,
      freed_by: "Guessed",
    },
  ],
  [
    "a step held without its blocker",
    { kind: "DriverAction", state: "Held", approved_at: 1, decision: "Trash", detail: "x" },
  ],
  [
    "a blocker on a step that is not held",
    {
      kind: "DriverChore",
      state: "Done",
      started_at: 1,
      finished_at: 2,
      blocker: JSON.stringify(processBlocker("Xcode")),
    },
  ],
  [
    "a step being verified that started",
    { kind: "DriverAction", state: "Verifying", approved_at: 1, decision: "Trash", started_at: 1 },
  ],
];

const acceptedSince0019: ReadonlyArray<Row> = [
  [
    "a step held for the owner by an open app",
    {
      kind: "DriverAction",
      state: "Held",
      approved_at: 1,
      decision: "Trash",
      detail: "Xcode is running (pid 7)",
      blocker: JSON.stringify(processBlocker("Xcode")),
    },
  ],
  [
    "a step being verified",
    { kind: "DriverAction", state: "Verifying", approved_at: 1, decision: "Trash" },
  ],
];

describe("step table constraints", () => {
  const sqlite = new Database(":memory:");
  migrate(drizzle(sqlite), { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
  sqlite.prepare("INSERT INTO run (created_at) VALUES (1)").run();
  let no = 0;
  const insert = (columns: Record<string, string | number | null>) => {
    no += 1;
    const row = { run_id: 1, no, subject: "/x", spec: "{}", ...columns };
    const names = Object.keys(row);
    sqlite
      .prepare(
        `INSERT INTO step (${names.join(", ")}) VALUES (${names.map((n) => `@${n}`).join(", ")})`,
      )
      .run(row);
  };

  const refused: ReadonlyArray<readonly [string, Record<string, string | number | null>]> = [
    ["a consent step pending without asking", { kind: "DriverAction", state: "Pending" }],
    ["an approved step without an approval time", { kind: "DriverAction", state: "Approved" }],
    [
      "a consent step done without approval",
      { kind: "DriverAction", state: "Done", started_at: 1, finished_at: 2 },
    ],
    [
      "a consent step running without approval",
      { kind: "DriverAction", state: "Executing", started_at: 1 },
    ],
    ["a done step without a finish time", { kind: "DriverChore", state: "Done", started_at: 1 }],
    [
      "a failed step without its error",
      { kind: "DriverChore", state: "Failed", started_at: 1, finished_at: 2 },
    ],
    [
      "a withdrawal for another reason",
      { kind: "DriverAction", state: "Withdrawn", finished_at: 2, detail: "Bored" },
    ],
    [
      "discarding changes outside a worktree removal",
      {
        kind: "DriverAction",
        state: "Approved",
        approved_at: 1,
        discard_changes: 1,
        decision: "Trash",
      },
    ],
    ["an approval without a decision", { kind: "DriverAction", state: "Approved", approved_at: 1 }],
    [
      "a step decided to keep that ran",
      {
        kind: "DriverAction",
        state: "Done",
        approved_at: 1,
        decision: "Keep30",
        started_at: 1,
        finished_at: 2,
      },
    ],
    [
      "discarding changes in a worktree that is kept",
      {
        kind: "DriverAction",
        spec: '{"kind":"RemoveWorktree"}',
        state: "Approved",
        approved_at: 1,
        discard_changes: 1,
        decision: "Later",
      },
    ],
    [
      "an unknown decision",
      { kind: "DriverAction", state: "Approved", approved_at: 1, decision: "Shred" },
    ],
    [
      "freed bytes on a step that did not finish",
      { kind: "DriverChore", state: "Executing", started_at: 1, freed_bytes: 10 },
    ],
    [
      "freed bytes on a failed step",
      {
        kind: "DriverChore",
        state: "Failed",
        started_at: 1,
        finished_at: 2,
        detail: "x",
        freed_bytes: 1,
      },
    ],
    ...refusedSince0019,
    [
      "negative freed bytes",
      { kind: "DriverChore", state: "Done", started_at: 1, finished_at: 2, freed_bytes: -1 },
    ],
    ["an unknown kind", { kind: "Format", state: "Pending" }],
    ["an unknown state", { kind: "DriverChore", state: "Paused" }],
  ];

  for (const [name, columns] of refused) {
    test(`refuses ${name}`, () => {
      assert.throws(() => insert(columns), /CHECK constraint failed/);
    });
  }

  const accepted: ReadonlyArray<readonly [string, Record<string, string | number | null>]> = [
    ["a pending automatic step", { kind: "DriverChore", state: "Pending" }],
    // A run started from a measurement (`apply --from-measure`) proposes them too.
    ["an automatic step waiting for consent", { kind: "DriverChore", state: "Proposed" }],
    [
      "an approved automatic step that runs",
      { kind: "DriverChore", state: "Executing", started_at: 1, approved_at: 1, decision: "Trash" },
    ],
    [
      "an automatic step put off to a later run",
      {
        kind: "DriverChore",
        state: "Withdrawn",
        approved_at: 1,
        decision: "Later",
        finished_at: 2,
        detail: "Postponed",
      },
    ],
    [
      "an approved worktree removal that discards changes",
      {
        kind: "DriverAction",
        spec: '{"kind":"RemoveWorktree"}',
        state: "Approved",
        approved_at: 1,
        discard_changes: 1,
        decision: "Trash",
      },
    ],
    [
      "a step kept for a while, then withdrawn",
      {
        kind: "DriverAction",
        state: "Withdrawn",
        approved_at: 1,
        decision: "Keep30",
        finished_at: 2,
        detail: "Kept",
      },
    ],
    [
      "a done step with what it freed and a note",
      {
        kind: "DriverChore",
        state: "Done",
        started_at: 1,
        finished_at: 2,
        freed_bytes: 5,
        freed_by: "Measured",
        detail: "n",
      },
    ],
    ...acceptedSince0019,
    [
      "a done step that says nothing",
      { kind: "DriverChore", state: "Done", started_at: 1, finished_at: 2 },
    ],
    [
      "a step invalidated after approval",
      {
        kind: "DriverAction",
        state: "Invalidated",
        approved_at: 1,
        decision: "Trash",
        finished_at: 2,
        detail: "changed",
      },
    ],
  ];

  for (const [name, columns] of accepted) {
    test(`accepts ${name}`, () => {
      assert.doesNotThrow(() => insert(columns));
    });
  }
});
