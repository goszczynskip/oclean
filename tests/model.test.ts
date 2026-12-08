// Model-based test: random sequences of what the owner, the cron job and the
// repositories do, with the invariants checked after every operation.
import assert from "node:assert/strict";
import { test } from "vitest";
import { ALL } from "../src/domain/records.ts";
import { Effect, Exit, Match } from "effect";
import {
  type Arbitrary,
  array,
  assert as check,
  asyncProperty,
  boolean,
  constant,
  integer,
  nat,
  oneof,
  record,
} from "fast-check";
import { AbsolutePath, type RunId, SessionId, type StepNo } from "../src/domain/primitives.ts";
import { needsConsent, type Step } from "../src/domain/step.ts";
import { Store } from "../src/store/Store.ts";
import { applyNew } from "../src/workflows/apply.ts";
import { abortRun, continueRun, type Decisions } from "../src/workflows/consent.ts";
import { keepRepo } from "../src/workflows/keep.ts";
import { viewRun } from "../src/workflows/views.ts";
import { DAY, kindOf, makeWorld, START, WORKSPACE } from "./support/world.ts";

const approving = (approve: ReadonlyArray<StepNo>, discardChanges: boolean): Decisions => ({
  decide: approve.map((no) => ({ no, decision: "Trash" as const })),
  undecide: [],
  discardChanges,
  hold: false,
});

const repos = [
  `${WORKSPACE}/old`,
  `${WORKSPACE}/tutorials/react`,
  `${WORKSPACE}/main-wt`,
  `${WORKSPACE}/fresh`,
] as const;

type Op =
  | { readonly _tag: "apply" }
  | {
      readonly _tag: "continue";
      readonly older: boolean;
      readonly picks: ReadonlyArray<number>;
      readonly discard: boolean;
    }
  | { readonly _tag: "abort"; readonly older: boolean }
  | { readonly _tag: "keep"; readonly repo: number; readonly forever: boolean }
  | { readonly _tag: "touch"; readonly repo: number }
  | { readonly _tag: "dirty"; readonly repo: number }
  | { readonly _tag: "advance"; readonly days: number };

const repoIndex = integer({ min: 0, max: repos.length - 1 });
const ops: Arbitrary<Op> = oneof(
  constant({ _tag: "apply" as const }),
  record({
    _tag: constant("continue" as const),
    older: boolean(),
    picks: array(nat(5), { maxLength: 3 }),
    discard: boolean(),
  }),
  record({ _tag: constant("abort" as const), older: boolean() }),
  record({ _tag: constant("keep" as const), repo: repoIndex, forever: boolean() }),
  record({ _tag: constant("touch" as const), repo: repoIndex }),
  record({ _tag: constant("dirty" as const), repo: repoIndex }),
  record({ _tag: constant("advance" as const), days: integer({ min: 1, max: 100 }) }),
);

type Env = Awaited<ReturnType<typeof makeWorld>>;
type EnvServices =
  Parameters<Env["run"]>[0] extends Effect.Effect<unknown, unknown, infer R> ? R : never;

// A hold covers the trashing that comes after it (by order, not by clock:
// several operations can happen in the same second) until it expires.
interface Hold {
  readonly path: string;
  readonly afterTrashes: number;
  readonly until: number;
}

const allSteps = (env: Env) =>
  env.run(
    Effect.gen(function* () {
      const store = yield* Store;
      const runs = yield* store.recentRuns(10_000);
      const steps = yield* Effect.forEach(runs, (run) => store.steps(run.id));
      return { runs, steps: steps.flat() };
    }),
  );

const targetRun = async (env: Env, older: boolean): Promise<RunId | null> => {
  const { runs } = await allSteps(env);
  return (older ? runs[1] : runs[0])?.id ?? null;
};

const waiting = (steps: ReadonlyArray<Step>, run: RunId) =>
  steps.filter(
    (step) =>
      step.runId === run && (step.state._tag === "Proposed" || step.state._tag === "Approved"),
  );

// Whether the program refused (failed) the command.
const refuses = async <E>(env: Env, effect: Effect.Effect<unknown, E, EnvServices>) =>
  Exit.isFailure(await env.run(Effect.exit(effect)));

const pickSteps = async (env: Env, run: RunId, picks: ReadonlyArray<number>) => {
  const open = waiting((await allSteps(env)).steps, run);
  return picks.flatMap((index) => open[index % Math.max(open.length, 1)]?.no ?? []);
};

const performContinue = async (env: Env, op: Extract<Op, { _tag: "continue" }>) => {
  const run = await targetRun(env, op.older);
  if (run === null) return false;
  return refuses(env, continueRun(run, approving(await pickSteps(env, run, op.picks), op.discard)));
};

const performAbort = async (env: Env, op: Extract<Op, { _tag: "abort" }>) => {
  const run = await targetRun(env, op.older);
  return run === null ? false : refuses(env, abortRun(run));
};

const performKeep = async (env: Env, op: Extract<Op, { _tag: "keep" }>, holds: Array<Hold>) => {
  const path = repos[op.repo] ?? repos[0];
  const hold = op.forever
    ? ({ _tag: "Forever" } as const)
    : ({ _tag: "For", seconds: 30 * DAY } as const);
  const afterTrashes = env.world.trashLog.length;
  const refused = await refuses(env, keepRepo(AbsolutePath.make(path), hold));
  if (!refused) {
    // A new keep replaces the repository's earlier one, which ends now.
    for (const [index, earlier] of holds.entries()) {
      if (earlier.path === path && earlier.until > env.world.now) {
        holds[index] = { ...earlier, until: env.world.now };
      }
    }
    holds.push({ path, afterTrashes, until: op.forever ? Infinity : env.world.now + 30 * DAY });
  }
  return refused;
};

// What happens to a repository behind the program's back.
const performTouch = (env: Env, op: Extract<Op, { _tag: "touch" | "dirty" }>) => {
  const repo = env.world.repos.get(repos[op.repo] ?? repos[0]);
  if (repo === undefined) return false;
  if (op._tag === "touch") repo.lastActivity = env.world.now;
  else repo.dirty = !repo.dirty;
  return false;
};

const performAdvance = async (env: Env, op: Extract<Op, { _tag: "advance" }>) => {
  await env.at(env.world.now + op.days * DAY);
  return false;
};

// Runs one operation; returns whether the program refused it.
const perform = (env: Env, op: Op, holds: Array<Hold>): Promise<boolean> | boolean =>
  Match.valueTags(op, {
    apply: () =>
      refuses(env, applyNew(ALL, { _tag: "Session", session: SessionId.make("ses_model") })),
    continue: (o) => performContinue(env, o),
    abort: (o) => performAbort(env, o),
    keep: (o) => performKeep(env, o, holds),
    touch: (o) => performTouch(env, o),
    dirty: (o) => performTouch(env, o),
    advance: (o) => performAdvance(env, o),
  });

const checkInvariants = async (env: Env, holds: ReadonlyArray<Hold>) => {
  const { runs, steps } = await allSteps(env);
  // Nothing is left half-done once a command returns.
  assert.ok(
    !steps.some((step) => step.state._tag === "Pending" || step.state._tag === "Executing"),
    "no stranded steps",
  );
  // Only the newest run can wait for consent.
  for (const [index, run] of runs.entries()) {
    const status = (await env.run(viewRun(run.id))).status;
    if (index > 0) assert.notEqual(status, "AwaitingConsent", `r${run.id} is not the newest`);
  }
  for (const [order, entry] of env.world.trashLog.entries()) {
    // Nothing reaches the Trash without a done, approved step for it.
    const approved = steps.find(
      (step) =>
        step.subject === entry.path &&
        step.state._tag === "Done" &&
        needsConsent(step.spec) &&
        step.state.approval !== null,
    );
    assert.ok(approved !== undefined, `${entry.path} was trashed with consent`);
    // An archived original goes only once its archive exists.
    if (kindOf(approved) === "TrashOriginal")
      assert.ok(entry.archived, `${entry.path} had an archive`);
    // Nothing kept goes.
    assert.ok(
      !holds.some(
        (hold) => hold.path === entry.path && order >= hold.afterTrashes && entry.at < hold.until,
      ),
      `${entry.path} was not kept`,
    );
  }
};

test("random days of a cleanup keep their promises", async () => {
  await check(
    asyncProperty(array(ops, { minLength: 1, maxLength: 14 }), async (sequence) => {
      const env = await makeWorld();
      env.world.add(repos[0], 120, START);
      env.world.add(repos[1], 120, START);
      env.world.add(`${WORKSPACE}/main`, 1, START);
      env.world.add(repos[2], 45, START, { main: `${WORKSPACE}/main`, branch: "feat" });
      env.world.add(repos[3], 3, START);
      const holds: Array<Hold> = [];
      try {
        for (const op of sequence) {
          const before = await allSteps(env);
          const refused = await perform(env, op, holds);
          // A refused command records nothing.
          if (refused)
            assert.deepEqual(
              (await allSteps(env)).steps,
              before.steps,
              `refused ${op._tag} changed nothing`,
            );
          await checkInvariants(env, holds);
        }
      } finally {
        await env.dispose();
      }
    }),
    {
      numRuns: 150,
      examples: [
        [
          [
            { _tag: "keep", repo: 1, forever: true },
            { _tag: "keep", repo: 1, forever: false },
            { _tag: "advance", days: 30 },
            { _tag: "apply" },
            { _tag: "continue", older: false, picks: [0], discard: false },
            { _tag: "continue", older: false, picks: [3], discard: false },
          ],
        ],
      ],
    },
  );
});
