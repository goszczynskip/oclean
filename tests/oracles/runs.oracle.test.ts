// A run under the owner's commands (laws D1, M5, K1): on a world of idle
// repositories and any sequence of new runs, decisions (some naming no step,
// some held), pauses, another process acting, aborts and keeps, a command
// that refuses records nothing, a paused run starts no step until the owner
// continues it, an aborted run's waiting steps all leave as aborted, and
// keeping a repository takes its open steps out of the run, and what a dead
// process left under way is settled by the next command that takes the lock.
import { array, boolean, constantFrom, nat, oneof, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { Effect, Exit } from "effect";
import { AbsolutePath, EpochSeconds, type RunId, StepNo } from "../../src/domain/primitives.ts";
import { ALL } from "../../src/domain/records.ts";
import type { Step } from "../../src/domain/step.ts";
import { Store } from "../../src/store/Store.ts";
import { actOnDecided } from "../../src/workflows/act.ts";
import { applyNew } from "../../src/workflows/apply.ts";
import { pauseRun } from "../../src/workflows/asks.ts";
import { abortRun, continueRun } from "../../src/workflows/consent.ts";
import { keepRepo } from "../../src/workflows/keep.ts";
import { decisions } from "../support/decisions.ts";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { makeWorld, START, WORKSPACE } from "../support/world.ts";

const REPOS = [`${WORKSPACE}/old`, `${WORKSPACE}/tutorials/react`, `${WORKSPACE}/main-wt`] as const;

type Op =
  | { readonly k: "apply" }
  | {
      readonly k: "continue";
      readonly picks: ReadonlyArray<number>;
      // Also decide a step the run does not have: the command is refused.
      readonly stray: boolean;
      readonly hold: boolean;
    }
  | { readonly k: "pause" }
  | { readonly k: "act" }
  | { readonly k: "abort" }
  | { readonly k: "keep"; readonly repo: number }
  // A process dies with a decided step being verified, or running.
  | { readonly k: "crash"; readonly running: boolean };

const opArb = oneof(
  record({ k: constantFrom("apply" as const) }),
  record({
    k: constantFrom("continue" as const),
    picks: array(nat(5), { maxLength: 3 }),
    stray: boolean(),
    hold: boolean(),
  }),
  record({ k: constantFrom("pause" as const) }),
  record({ k: constantFrom("act" as const) }),
  record({ k: constantFrom("abort" as const) }),
  record({ k: constantFrom("keep" as const), repo: nat(REPOS.length - 1) }),
  record({ k: constantFrom("crash" as const), running: boolean() }),
);

interface Plan {
  readonly ops: ReadonlyArray<Op>;
}

type Env = Awaited<ReturnType<typeof makeWorld>>;

// Every step of every run, as stored.
const stepsNow = (env: Env) =>
  env.run(
    Effect.gen(function* () {
      const store = yield* Store;
      const runs = yield* store.recentRuns(10_000);
      const steps = yield* Effect.forEach(runs, (run) => store.steps(run.id));
      return { newest: runs[0]?.id ?? null, steps: steps.flat() };
    }),
  );

const WAITING = new Set(["Proposed", "Approved", "Held"]);

const pickOf = (steps: ReadonlyArray<Step>, run: RunId, picks: ReadonlyArray<number>) => {
  const open = steps.filter((step) => step.runId === run && WAITING.has(step.state._tag));
  return picks.flatMap((index) => open[index % Math.max(open.length, 1)]?.no ?? []);
};

// A process that took a decided step and died: the step stays being
// verified, or running. Nothing is refused.
const died = async (env: Env, steps: ReadonlyArray<Step>, running: boolean) => {
  const step = steps.find(
    (one) => one.state._tag === "Approved" && one.state.approval.decision === "Trash",
  );
  if (step === undefined) return false;
  await env.run(
    Effect.gen(function* () {
      const store = yield* Store;
      const verifying = yield* store.move(step, { _tag: "verify" });
      if (running) yield* store.move(verifying, { _tag: "start", at: EpochSeconds.make(START) });
    }),
  );
  return false;
};

type Services =
  Parameters<Env["run"]>[0] extends Effect.Effect<unknown, unknown, infer R> ? R : never;

// Whether the command refused.
const refuses = async <E>(env: Env, effect: Effect.Effect<unknown, E, Services>) =>
  Exit.isFailure(await env.run(Effect.exit(effect)));

// The command an op makes of the newest run, and whether it refused; null
// when there is no run to make it of.
const perform = (env: Env, op: Op, run: RunId | null, steps: ReadonlyArray<Step>) => {
  if (op.k === "apply") return refuses(env, applyNew(ALL, { _tag: "Quiet" }));
  if (op.k === "keep") {
    const path = AbsolutePath.make(REPOS[op.repo] ?? REPOS[0]);
    return refuses(env, keepRepo(path, { _tag: "Forever" }));
  }
  if (run === null) return null;
  if (op.k === "crash") return died(env, steps, op.running);
  if (op.k === "pause") return refuses(env, pauseRun(run));
  if (op.k === "act") return refuses(env, actOnDecided(run));
  if (op.k === "abort") return refuses(env, abortRun(run));
  const nos = [...pickOf(steps, run, op.picks), ...(op.stray ? [StepNo.make(999)] : [])];
  const decided = nos.map((no) => ({ no, decision: "Trash" as const }));
  return refuses(env, continueRun(run, decisions(decided, { hold: op.hold })));
};

const shape = (step: Step) => ({
  run: step.runId,
  no: step.no,
  subject: step.subject,
  state: step.state._tag,
  reason: "reason" in step.state ? step.state.reason : null,
  step: step.state,
});

const drive = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const env = await makeWorld();
  try {
    env.world.add(REPOS[0], 120, START, { artifacts: [`${REPOS[0]}/node_modules`] });
    env.world.add(REPOS[1], 120, START);
    env.world.add(`${WORKSPACE}/main`, 1, START);
    env.world.add(REPOS[2], 45, START, { main: `${WORKSPACE}/main`, branch: "feat" });
    for (const op of plan.ops) {
      const before = await stepsNow(env);
      const trashed = env.world.trashLog.length;
      const refused = await perform(env, op, before.newest, before.steps);
      if (refused === null) continue;
      const after = await stepsNow(env);
      observe("op", {
        op,
        run: before.newest,
        refused,
        before: before.steps.map((step) => shape(step)),
        after: after.steps.map((step) => shape(step)),
        trashed: env.world.trashLog.length - trashed,
      });
    }
  } finally {
    await env.dispose();
  }
};

// ---- the laws ------------------------------------------------------------------------

type Shaped = ReturnType<typeof shape>;

interface Seen {
  readonly op: Op;
  readonly run: number | null;
  readonly refused: boolean;
  readonly before: ReadonlyArray<Shaped>;
  readonly after: ReadonlyArray<Shaped>;
  readonly trashed: number;
}

const byStep = (steps: ReadonlyArray<Shaped>) =>
  new Map(steps.map((one) => [`${one.run}/${one.no}`, one]));

// What became of each step that waited for the owner, by what the law says.
const leftAs = (seen: Seen, picked: (one: Shaped) => boolean) => {
  const after = byStep(seen.after);
  return seen.before
    .filter((one) => WAITING.has(one.state) && picked(one))
    .map((one) => {
      const now = after.get(`${one.run}/${one.no}`);
      return [one.no, now?.state ?? null, now?.reason ?? null];
    });
};

// Nothing in these histories gives a new run or an abort of the newest run a
// reason to refuse (a keep has one: its repository went to the Trash).
const GOES_THROUGH = new Set(["apply", "abort"]);

const refusedRecordsNothing = (seen: Seen) =>
  differs(
    "op",
    "D1 a command with nothing wrong in it is not refused: a new run, an abort of the newest",
    seen.refused && GOES_THROUGH.has(seen.op.k),
    false,
  ) ??
  (seen.refused
    ? differs(
        "op",
        "D1 a command that refuses records nothing",
        { steps: seen.after, trashed: seen.trashed },
        { steps: seen.before, trashed: 0 },
      )
    : undefined);

const pausedStartsNothing = (seen: Seen, paused: boolean) =>
  paused && seen.op.k === "act"
    ? differs(
        "op",
        "M5 a paused run starts no step until the owner continues it",
        { states: seen.after.map((one) => one.state), trashed: seen.trashed },
        { states: seen.before.map((one) => one.state), trashed: 0 },
      )
    : undefined;

const abortWithdraws = (seen: Seen) =>
  seen.op.k === "abort" && !seen.refused
    ? differs(
        "op",
        "M5 an aborted run's waiting steps all leave, as aborted",
        leftAs(seen, (one) => one.run === seen.run),
        leftAs(seen, (one) => one.run === seen.run).map(([no]) => [no, "Withdrawn", "Aborted"]),
      )
    : undefined;

const keepWithdraws = (seen: Seen) => {
  const path = seen.op.k === "keep" ? (REPOS[seen.op.repo] ?? REPOS[0]) : null;
  const open = (one: Shaped) => one.subject === path && one.state !== "Held";
  return path === null || seen.refused
    ? null
    : differs(
        "op",
        "K1 keeping a repository takes its open steps out of the run, as kept",
        leftAs(seen, open),
        leftAs(seen, open).map(([no]) => [no, "Withdrawn", "Kept"]),
      );
};

// The commands that take the lock, and so first settle what a dead process
// left under way.
const LOCKING = new Set(["apply", "continue", "abort", "keep"]);

const UNDER_WAY = new Set(["Pending", "Verifying", "Executing"]);

const settlesWhatDied = (seen: Seen) => {
  if (!LOCKING.has(seen.op.k) || seen.refused) return null;
  const after = byStep(seen.after);
  const was = (state: string) =>
    seen.before
      .filter((one) => one.state === state)
      .map((one) => [one.no, after.get(`${one.run}/${one.no}`)?.state ?? null]);
  return (
    differs(
      "op",
      "R2 a command that takes the lock leaves no step under way",
      seen.after.filter((one) => UNDER_WAY.has(one.state)).map((one) => one.no),
      [],
    ) ??
    differs(
      "op",
      "R2 a step a dead process left running fails as interrupted",
      was("Executing"),
      was("Executing").map(([no]) => [no, "Failed"]),
    ) ??
    differs(
      "op",
      "R2 a step a dead process was verifying keeps the owner's decision: it waits again",
      was("Verifying").filter(([, state]) => state === "Invalidated" || state === "Failed"),
      [],
    )
  );
};

// The laws on one command, given whether its run was paused.
const judge = (seen: Seen, paused: boolean) =>
  refusedRecordsNothing(seen) ??
  pausedStartsNothing(seen, paused) ??
  abortWithdraws(seen) ??
  keepWithdraws(seen) ??
  settlesWhatDied(seen);

// Which runs the owner paused and has not continued since, after a command.
const pausedAfter = (paused: ReadonlySet<number>, seen: Seen): ReadonlySet<number> => {
  if (seen.refused || seen.run === null) return paused;
  if (seen.op.k === "pause") return new Set([...paused, seen.run]);
  const resumed = seen.op.k === "continue" && !seen.op.hold;
  return resumed ? new Set([...paused].filter((run) => run !== seen.run)) : paused;
};

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  let paused: ReadonlySet<number> = new Set();
  for (const { checkpoint, value } of observations) {
    if (checkpoint !== "op") continue;
    const seen = value as Seen;
    const verdict = judge(seen, seen.run !== null && paused.has(seen.run));
    if (verdict !== undefined && verdict !== null) return verdict;
    paused = pausedAfter(paused, seen);
  }
  return pass;
};

const decideAll = { k: "continue", picks: [0, 1, 2], stray: false, hold: true } as const;

oracleProperty<Plan, null>({
  id: "runs",
  law: {
    statement:
      "For every sequence of new runs, decisions (some naming a step the run does not have, some held), pauses, another process acting on the newest run, aborts and keeps: a command that refuses records nothing (D1); while the owner has paused a run and not continued it, acting on it starts no step and trashes nothing, and an aborted run's waiting steps all leave as aborted (M5); keeping a repository takes its open steps out of the run as kept (K1); a command that takes the lock leaves no step under way: one a dead process left running fails as interrupted, one it was verifying for the Trash waits again (R2)",
    authority:
      "owner decision 2026-12-04 (the engine laws of the inventory: D1 a refused command records nothing; M5 paused → no step starts, abort → every waiting step Withdrawn; K1 keep withdraws the open steps for the target); src/run (recovery after a crash) and src/domain/machine.ts's table (Verifying requeues to Approved; Executing fails)",
    limits:
      "Three repositories (one a linked worktree) in the test world, the newest run only; K1 judges the steps whose subject is the kept repository (which other steps its keep target covers is src/domain/keepTarget.ts's); a step held by what is in its way stays held through a keep",
  },
  owns: [
    "src/workflows/consent.ts#continueRun",
    "src/workflows/consent.ts#abortRun",
    "src/workflows/asks.ts#pauseRun",
    "src/workflows/act.ts#actOnDecided",
    "src/workflows/keep.ts#keepRepo",
    "src/run/drive.ts#recover",
  ],
  histories: {
    arbitrary: record({ ops: array(opArb, { minLength: 1, maxLength: 8 }) }),
    runs: 30,
    fixedSeeds: [1],
    fixed: [
      {
        name: "decided, paused, another process acts, continued",
        history: {
          ops: [
            { k: "apply" },
            decideAll,
            { k: "pause" },
            { k: "act" },
            { k: "continue", picks: [], stray: false, hold: false },
          ],
        },
      },
      {
        name: "decided, then aborted",
        history: { ops: [{ k: "apply" }, decideAll, { k: "abort" }, { k: "act" }] },
      },
      {
        name: "a decision naming no step is refused whole",
        history: { ops: [{ k: "apply" }, { ...decideAll, stray: true, hold: false }] },
      },
      {
        name: "a process dies verifying, another running; the next commands settle them",
        history: {
          ops: [
            { k: "apply" },
            decideAll,
            { k: "crash", running: false },
            { k: "abort" },
            { k: "apply" },
            decideAll,
            { k: "crash", running: true },
            { k: "continue", picks: [], stray: false, hold: true },
          ],
        },
      },
      {
        name: "kept while its steps wait",
        history: { ops: [{ k: "apply" }, decideAll, { k: "keep", repo: 0 }, { k: "act" }] },
      },
    ],
  },
  model: () => null,
  driver: recording(drive),
  check: (plan, observations) => thrownVerdict(observations) ?? check(plan, observations),
  timeout: 120_000,
});
