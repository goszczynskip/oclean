// Superseding (law SU1): on a world of idle repositories and any sequence of
// new runs over the whole home, a project or a worktree, a new run takes over
// only the older runs of its own scope: their waiting steps leave as
// superseded, only the newest run of each scope still waits for the owner,
// and continuing an older one is refused.
import { array, boolean, constantFrom, nat, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { Effect, Exit } from "effect";
import { AbsolutePath } from "../../src/domain/primitives.ts";
import { ALL, type RunScope } from "../../src/domain/records.ts";
import type { Step } from "../../src/domain/step.ts";
import { applyNew } from "../../src/workflows/apply.ts";
import { continueRun } from "../../src/workflows/consent.ts";
import { viewRun } from "../../src/workflows/views.ts";
import { deciding } from "../support/decisions.ts";
import { makeWorld, START, WORKSPACE } from "../support/world.ts";

const app = AbsolutePath.make(`${WORKSPACE}/app`);
const app2 = AbsolutePath.make(`${WORKSPACE}/app2`);
const feat = AbsolutePath.make(`${WORKSPACE}/wt/app-feat`);

const SCOPES: Readonly<Record<string, RunScope>> = {
  all: ALL,
  app: { _tag: "Project", path: app },
  app2: { _tag: "Project", path: app2 },
  feat: { _tag: "Worktree", path: feat },
};

interface Plan {
  readonly runs: ReadonlyArray<"all" | "app" | "app2" | "feat">;
  // Which runs report to no session (Quiet), by their place in the order.
  readonly quiet: ReadonlyArray<boolean>;
  // Which run the owner then tries to continue, by its place in the order.
  readonly continueAt: number;
}

const historyArb = record({
  runs: array(constantFrom<Plan["runs"][number]>("all", "app", "app2", "feat"), {
    minLength: 1,
    maxLength: 5,
  }),
  quiet: array(boolean(), { maxLength: 5 }),
  continueAt: nat(4),
});

const waiting = (steps: ReadonlyArray<Step>) =>
  steps.filter((step) => step.state._tag === "Proposed" || step.state._tag === "Approved").length;

const drive = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const env = await makeWorld();
  try {
    env.world.add(app, 120, START, { artifacts: [`${app}/node_modules`] });
    env.world.add(feat, 45, START, { main: app, branch: "feat", bytes: 4_000 });
    env.world.add(app2, 120, START, { artifacts: [`${app2}/node_modules`] });
    const made: Array<{ scope: string; id: number; waited: number; session: string | null }> = [];
    // Each run reports to a session of its own, or quietly to none.
    for (const [at, scope] of plan.runs.entries()) {
      const report =
        plan.quiet[at] === true ? ({ _tag: "Quiet" } as const) : ({ _tag: "NewSession" } as const);
      const run = await env.run(applyNew(SCOPES[scope] ?? ALL, report));
      made.push({ scope, id: run.run.id, waited: waiting(run.steps), session: run.run.session });
    }
    const now = await Promise.all(
      made.map(async (one) => {
        const steps = (await env.run(viewRun(one.id as never))).steps;
        const reasons = steps.flatMap((step) =>
          step.state._tag === "Invalidated" ? [step.state.reason] : [],
        );
        const heard = env.world.told.filter(
          (told) => told.session === one.session && told.description === "Cleanup superseded",
        );
        return {
          ...one,
          waits: waiting(steps),
          reasons: [...new Set(reasons)],
          heard: heard.map((told) => told.text),
        };
      }),
    );
    observe("runs", now);
    const chosen = made[plan.continueAt % made.length];
    if (chosen === undefined) return;
    const view = await env.run(viewRun(chosen.id as never));
    const tried = await env.run(
      Effect.exit(
        continueRun(
          chosen.id as never,
          deciding(
            view.steps.filter((step) => step.state._tag === "Proposed"),
            "Later",
            { hold: true },
          ),
        ),
      ),
    );
    observe("continue", {
      at: plan.continueAt % made.length,
      refused: Exit.isFailure(tried),
      waited: waiting(view.steps),
    });
  } finally {
    await env.dispose();
  }
};

// The newest run of each scope: the only one that may still wait.
const newestOf = (runs: Plan["runs"]) => new Set(runs.map((scope) => runs.lastIndexOf(scope)));

interface Seen {
  readonly id: number;
  readonly scope: string;
  readonly waited: number;
  readonly waits: number;
  readonly reasons: ReadonlyArray<string>;
  readonly session: string | null;
  // What it heard; a word that is no text is a fault the law names.
  readonly heard: ReadonlyArray<unknown>;
}

const judgeRuns = (newest: ReadonlySet<number>, runs: ReadonlyArray<Seen>) => {
  // Who took each older run over: the next run of its scope.
  const takenBy = runs.map(
    (one, at) => runs.slice(at + 1).find((later) => later.scope === one.scope)?.id ?? null,
  );
  return (
    differs(
      "runs",
      "SU1 a superseded run's waiting steps leave saying which run took over",
      runs.map((one) => one.reasons),
      runs.map((one, at) => {
        const by = takenBy[at];
        return by === null || by === undefined || one.waited === 0 ? [] : [`superseded by r${by}`];
      }),
    ) ??
    differs(
      "runs",
      "SU1 a superseded run's session, if it has one, hears, once, which run took over and how many of its steps waited",
      runs.map((one) => one.heard.map((text) => String(text).split(" steps")[0])),
      runs.map((one, at) => {
        const by = takenBy[at];
        return by === null || by === undefined || one.waited === 0 || one.session === null
          ? []
          : [`r${one.id} was superseded by r${by}: its ${one.waited} waiting`];
      }),
    ) ??
    differs(
      "runs",
      "SU1 a new run takes over only its own scope's older runs: only the newest of each still waits",
      runs.map((one) => one.waits),
      runs.map((one, at) => (newest.has(at) ? one.waited : 0)),
    )
  );
};

const judgeContinue = (newest: ReadonlySet<number>, value: unknown) => {
  const { at, refused, waited } = value as { at: number; refused: boolean; waited: number };
  // The newest run with nothing waiting has nothing to continue.
  if (newest.has(at) && waited === 0) return null;
  return differs(
    "continue",
    "SU1 only the newest run of a scope can be continued",
    refused,
    !newest.has(at),
  );
};

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const newest = newestOf(plan.runs);
  for (const { checkpoint, value } of observations) {
    const verdict =
      checkpoint === "runs"
        ? judgeRuns(newest, value as ReadonlyArray<Seen>)
        : checkpoint === "continue"
          ? judgeContinue(newest, value)
          : null;
    if (verdict !== undefined && verdict !== null) return verdict;
  }
  return pass;
};

oracleProperty<Plan, null>({
  id: "supersede",
  law: {
    statement:
      "For every sequence of new runs over the home, a project or a worktree, each takes over only the older runs of its own scope: their waiting steps leave, so only the newest run of each scope still waits for the owner (runs of other scopes keep theirs), its session hears which run took over and how many of its steps waited, and continuing a run a newer one of its scope took over is refused (SU1)",
    authority:
      "owner decision 2026-12-04 (engine laws SU; was docs/architecture.md, removed 2026-12-05: only the newest run of a scope can be continued, so nothing is approved in a form the owner has not seen); src/workflows/supersede.ts's contract (each older run's session hears where its plan went)",
    limits:
      "Three repositories (one with a linked worktree) in the test world; runs are planned, not acted on, each with a session of its own; a message's words beyond the runs and the count are tests/supersede.test.ts's",
  },
  owns: ["src/workflows/supersede.ts#supersedeOlder", "src/workflows/supersede.ts#tellSuperseded"],
  histories: { arbitrary: historyArb, runs: 12, fixedSeeds: [1] },
  model: () => null,
  driver: recording(drive),
  check: (plan, observations) => thrownVerdict(observations) ?? check(plan, observations),
  timeout: 120_000,
});
