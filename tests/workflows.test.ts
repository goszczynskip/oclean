// The commands end to end, on a machine in memory: what they change, what they
// refuse, and what a refusal leaves untouched.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { ALL } from "../src/domain/records.ts";
import { Effect, Exit } from "effect";
import { AbsolutePath, EpochSeconds, type RunId, type StepNo } from "../src/domain/primitives.ts";
import { recover } from "../src/run/drive.ts";
import { Lock } from "../src/system/Lock.ts";
import { Store } from "../src/store/Store.ts";
import { applyNew, type Report } from "../src/workflows/apply.ts";

const quiet: Report = { _tag: "Quiet" };
import { abortRun, continueRun, type Decisions } from "../src/workflows/consent.ts";
import { keepRepo } from "../src/workflows/keep.ts";
import { viewRun } from "../src/workflows/views.ts";
import { DAY, kindOf, makeWorld, START, WORKSPACE } from "./support/world.ts";
import { HOME } from "./support/constants.ts";
import { deciding } from "./support/decisions.ts";

const approving = (
  approve: ReadonlyArray<StepNo>,
  discardChanges: boolean,
  confirmDestructive: ReadonlyArray<StepNo> = [],
): Decisions => ({
  decide: approve.map((no) => ({ no, decision: "Trash" as const })),
  undecide: [],
  discardChanges,
  hold: false,
  confirmDestructive,
});

const old = AbsolutePath.make(`${WORKSPACE}/old`);

const stepOf = (
  view: {
    readonly steps: ReadonlyArray<{
      readonly no: StepNo;
      readonly spec: { readonly kind: string };
    }>;
  },
  tag: string,
) => {
  const found = view.steps.find((step) => kindOf(step) === tag);
  if (found === undefined) return assert.fail(`no ${tag} step`);
  return found.no;
};

const states = (view: {
  readonly steps: ReadonlyArray<{
    readonly spec: { readonly kind: string };
    readonly state: { readonly _tag: string };
  }>;
}) => view.steps.map((step) => `${kindOf(step)}:${step.state._tag}`);

// What a process that died halfway through trashing leaves in the store.
const dieWhileTrashing = (run: RunId) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const steps = yield* store.steps(run);
    const trash = steps.find((step) => kindOf(step) === "TrashOriginal");
    if (trash === undefined) return assert.fail("no TrashOriginal step");
    const at = EpochSeconds.make(START);
    const approved = yield* store.move(trash, {
      _tag: "approve",
      approval: { at, discardChanges: false, decision: "Trash" },
    });
    return yield* store.move(approved, { _tag: "start", at });
  });

describe("apply", () => {
  test("runs what needs no consent and waits for the rest", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const view = await env.run(applyNew(ALL, quiet));
    assert.deepEqual(states(view), ["GitGc:Done", "Archive:Done", "TrashOriginal:Proposed"]);
    assert.equal(view.status, "AwaitingConsent");
    assert.equal(env.world.archives.size, 1);
    assert.deepEqual(env.world.trash, []);
    await env.dispose();
  });

  test("approved, the original goes to the Trash and the run completes", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const first = await env.run(applyNew(ALL, quiet));
    const view = await env.run(
      continueRun(first.run.id, approving([stepOf(first, "TrashOriginal")], false)),
    );
    assert.deepEqual(env.world.trash, [old]);
    assert.equal(view.status, "Completed");
    const again = await env.run(
      Effect.exit(continueRun(first.run.id, approving([stepOf(first, "TrashOriginal")], false))),
    );
    assert.ok(Exit.isFailure(again), "a done step cannot be approved twice");
    await env.dispose();
  });

  test("a step changed since it was planned is invalidated, not run", async () => {
    const env = await makeWorld();
    const repo = env.world.add(old, 120, START);
    const first = await env.run(applyNew(ALL, quiet));
    repo.dirty = true;
    const view = await env.run(
      continueRun(first.run.id, approving([stepOf(first, "TrashOriginal")], false)),
    );
    assert.deepEqual(env.world.trash, []);
    assert.deepEqual(states(view).at(-1), "TrashOriginal:Invalidated");
    await env.dispose();
  });

  test("a superseded run cannot be continued, and refusing changes nothing", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const first = await env.run(applyNew(ALL, quiet));
    await env.at(START + DAY);
    await env.run(applyNew(ALL, quiet));
    const before = await env.run(viewRun(first.run.id));
    const refused = await env.run(
      Effect.exit(continueRun(first.run.id, approving([stepOf(first, "TrashOriginal")], false))),
    );
    const after = await env.run(viewRun(first.run.id));
    assert.ok(Exit.isFailure(refused));
    assert.match(String(refused.cause), /superseded by r2/);
    assert.equal(after.status, "Superseded");
    assert.deepEqual(after.steps, before.steps);
    assert.deepEqual(env.world.trash, []);
    await env.dispose();
  });

  test("a worktree with uncommitted changes needs --discard-changes and the owner's confirmation", async () => {
    const env = await makeWorld();
    env.world.add(`${WORKSPACE}/main`, 1, START);
    const worktree = `${WORKSPACE}/main-wt`;
    env.world.add(worktree, 45, START, { main: `${WORKSPACE}/main`, branch: "feat", dirty: true });
    const first = await env.run(applyNew(ALL, quiet));
    const no = stepOf(first, "RemoveWorktree");
    const refused = await env.run(Effect.exit(continueRun(first.run.id, approving([no], false))));
    assert.ok(Exit.isFailure(refused));
    // Losing the changes is losing something for good: confirmed, or refused.
    const unconfirmed = await env.run(
      Effect.exit(continueRun(first.run.id, approving([no], true))),
    );
    assert.match(JSON.stringify(unconfirmed), /--confirm-destructive s/);
    // A confirmation names a step decided for the Trash in the same command.
    const stray = await env.run(
      Effect.exit(continueRun(first.run.id, { ...approving([], false), confirmDestructive: [no] })),
    );
    assert.match(JSON.stringify(stray), /needs s\d+ decided for the Trash/);
    assert.ok(env.world.repos.has(worktree));
    await env.run(continueRun(first.run.id, approving([no], true, [no])));
    assert.ok(!env.world.repos.has(worktree));
    await env.dispose();
  });

  test("a Destructive worktree with uncommitted changes is kept or put off with no consent flag", async () => {
    const env = await makeWorld();
    env.world.add(`${WORKSPACE}/main`, 1, START);
    const worktree = `${WORKSPACE}/main-wt`;
    env.world.add(worktree, 45, START, { main: `${WORKSPACE}/main`, branch: "feat", dirty: true });
    const first = await env.run(applyNew(ALL, quiet));
    const no = stepOf(first, "RemoveWorktree");
    // Every decision but the Trash loses nothing: no flag is asked for.
    for (const decision of ["Keep30", "Keep90", "KeepForever", "Later"] as const) {
      const held = await env.run(
        continueRun(first.run.id, deciding([{ no }], decision, { hold: true })),
      );
      const state = held.steps.find((step) => step.no === no)?.state;
      assert.equal(state?._tag === "Approved" ? state.approval.decision : state?._tag, decision);
    }
    // Put off, it leaves the run and nothing is removed.
    const after = await env.run(continueRun(first.run.id, deciding([{ no }], "Later")));
    assert.equal(after.steps.find((step) => step.no === no)?.state._tag, "Withdrawn");
    assert.ok(env.world.repos.has(worktree));
    assert.deepEqual(env.world.trash, []);
    await env.dispose();
  });

  test("every refused decision is reported, in step order, and none is recorded", async () => {
    const env = await makeWorld();
    env.world.add(`${WORKSPACE}/main`, 1, START);
    for (const name of ["a", "b"]) {
      env.world.add(`${WORKSPACE}/main-${name}`, 45, START, {
        main: `${WORKSPACE}/main`,
        branch: name,
        dirty: true,
      });
    }
    const first = await env.run(applyNew(ALL, quiet));
    const worktrees = first.steps
      .filter((step) => kindOf(step) === "RemoveWorktree")
      .map((step) => step.no)
      .toSorted((a, b) => a - b);
    assert.equal(worktrees.length, 2);
    // Named in reverse, refused in step order: the message does not depend on it.
    const refused = await env.run(
      Effect.exit(continueRun(first.run.id, approving(worktrees.toReversed(), true))),
    );
    assert.ok(Exit.isFailure(refused));
    const message = String(refused.cause);
    const at = worktrees.map((no) => message.indexOf(`--confirm-destructive s${no}`));
    assert.ok(at.every((index) => index >= 0) && at[0]! < at[1]!, message);
    const after = await env.run(viewRun(first.run.id));
    assert.deepEqual(states(after), states(first));
    await env.dispose();
  });

  test("abort withdraws what waited, and nothing is trashed", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const first = await env.run(applyNew(ALL, quiet));
    const view = await env.run(abortRun(first.run.id));
    assert.equal(view.status, "Aborted");
    assert.deepEqual(env.world.trash, []);
    await env.dispose();
  });

  test("a run in a new session names it, reports as it goes, and hears the approvals", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const view = await env.run(applyNew(ALL, { _tag: "NewSession" }));
    // In the config's session folder, outside the owner's projects.
    assert.deepEqual(
      env.world.sessions.map((entry) => [entry.id, entry.directory]),
      [["ses_1", `${HOME}/.local/state/mac-cleanup`]],
    );
    assert.match(env.world.sessions[0]?.title ?? "", /^Mac cleanup · \d+ (Nov|Dec)/);
    assert.equal(view.run.session, "ses_1");
    assert.deepEqual(
      env.world.told.map((told) => told.description),
      ["Cleanup started", "Cleanup plan", "Cleanup report"],
    );
    assert.match(env.world.told[2]?.text ?? "", /wait for a decision/);
    // Only the report with something waiting wakes the session's agent.
    assert.deepEqual(
      env.world.told.map((told) => told.ask),
      [false, false, true],
    );

    await env.run(continueRun(view.run.id, approving([stepOf(view, "TrashOriginal")], false)));
    const last = env.world.told.at(-1);
    assert.equal(last?.session, "ses_1");
    assert.match(last?.text ?? "", /Approved 1 steps/);
    await env.dispose();
  });

  test("another process holding the lock stops apply before it plans", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const outcome = await env.run(
      Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* Lock).acquire;
          return yield* Effect.exit(applyNew(ALL, quiet));
        }),
      ),
    );
    assert.ok(Exit.isFailure(outcome));
    assert.match(String(outcome.cause), /LockHeld/);
    assert.equal(env.world.archives.size, 0);
    await env.dispose();
  });

  test("a step left running by a dead process is failed, not retried", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const first = await env.run(applyNew(ALL, quiet));
    await env.run(dieWhileTrashing(first.run.id));
    assert.equal((await env.run(viewRun(first.run.id))).status, "Interrupted");
    await env.run(
      Effect.scoped(
        Effect.andThen(
          Lock.use((lock) => lock.acquire),
          recover,
        ),
      ),
    );
    const view = await env.run(viewRun(first.run.id));
    assert.deepEqual(states(view).at(-1), "TrashOriginal:Failed");
    assert.deepEqual(env.world.trash, []);
    await env.dispose();
  });
});

describe("keep", () => {
  test("withdraws the open run's steps for the path and protects it from the next run", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const first = await env.run(applyNew(ALL, quiet));
    const kept = await env.run(keepRepo(old, { _tag: "For", seconds: 30 * DAY }));
    assert.equal(kept.withdrawn, 1);
    assert.equal((await env.run(viewRun(first.run.id))).status, "Completed");
    await env.at(START + DAY);
    const next = await env.run(applyNew(ALL, quiet));
    assert.ok(!states(next).some((state) => state.startsWith("TrashOriginal")));
    await env.dispose();
  });

  test("restores a trashed repository from its archive; --forever then deletes the archive", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const first = await env.run(applyNew(ALL, quiet));
    await env.run(continueRun(first.run.id, approving([stepOf(first, "TrashOriginal")], false)));
    assert.ok(!env.world.repos.has(old));
    const restored = await env.run(keepRepo(old, { _tag: "For", seconds: 30 * DAY }));
    assert.ok(env.world.repos.has(old));
    assert.notEqual(restored.restoredFrom, null);
    assert.equal(env.world.archives.size, 1, "a timed hold keeps the archive as a backup");
    const forever = await env.run(keepRepo(old, { _tag: "Forever" }));
    assert.ok(forever.archiveDeleted);
    assert.equal(env.world.archives.size, 0);
    await env.dispose();
  });

  test("refuses a path that is neither on disk nor archived", async () => {
    const env = await makeWorld();
    const outcome = await env.run(Effect.exit(keepRepo(old, { _tag: "Forever" })));
    assert.ok(Exit.isFailure(outcome));
    assert.match(String(outcome.cause), /does not exist and has no archive/);
    await env.dispose();
  });
});

describe("decisions", () => {
  test("decisions are recorded first; continue acts on the decided steps only", async () => {
    const env = await makeWorld();
    for (const name of ["a", "b", "c", "d"])
      env.world.add(`${WORKSPACE}/tutorials/${name}`, 120, START);
    const first = await env.run(applyNew(ALL, quiet));
    const [a, b, c, d] = first.steps
      .filter((step) => kindOf(step) === "TrashRepo")
      .map((step) => step.no);
    if (a === undefined || b === undefined || c === undefined || d === undefined) {
      assert.fail("four TrashRepo steps");
    }
    const record = { undecide: [], discardChanges: false, hold: true };
    await env.run(
      continueRun(first.run.id, {
        ...record,
        decide: [
          { no: a, decision: "Later" },
          { no: b, decision: "Keep30" },
          { no: c, decision: "Later" },
        ],
      }),
    );
    // A decision can change before the run goes on.
    await env.run(continueRun(first.run.id, { ...record, decide: [{ no: a, decision: "Trash" }] }));
    assert.deepEqual(env.world.trash, []);

    const done = await env.run(
      continueRun(first.run.id, { decide: [], undecide: [], discardChanges: false, hold: false }),
    );
    const stateOf = (no: number) => done.steps.find((step) => step.no === no)?.state;
    assert.deepEqual(env.world.trash, [`${WORKSPACE}/tutorials/a`]);
    assert.deepEqual(
      [stateOf(b), stateOf(c)].map((state) =>
        state?._tag === "Withdrawn" ? state.reason : state?._tag,
      ),
      ["Kept", "Postponed"],
    );
    // The undecided step still waits, so the run does too.
    assert.equal(stateOf(d)?._tag, "Proposed");
    assert.equal(done.status, "AwaitingConsent");
    await env.dispose();
  });

  test("a step decided to keep or put off never runs", async () => {
    const env = await makeWorld();
    env.world.add(`${WORKSPACE}/tutorials/a`, 120, START);
    const first = await env.run(applyNew(ALL, quiet));
    const no = stepOf(first, "TrashRepo");
    const later = await env.run(
      continueRun(first.run.id, {
        decide: [{ no, decision: "Later" }],
        undecide: [],
        discardChanges: false,
        hold: true,
      }),
    );
    const step = later.steps.find((candidate) => candidate.no === no);
    if (step === undefined) assert.fail("no step");
    const started = await env.run(
      Effect.exit(
        Store.use((store) => store.move(step, { _tag: "start", at: EpochSeconds.make(START) })),
      ),
    );
    assert.equal(Exit.isFailure(started), true);
    await env.dispose();
  });
});
