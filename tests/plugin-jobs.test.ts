// Long work of the plugin's server part runs as jobs: a request answers
// within a moment whether or not the work is done, the work goes on and its
// result stays when the request is gone (timed out, the window closed), work
// under the same key is joined rather than run twice, and a failure keeps its
// reason. Then the schedules: nothing is switched on unless the owner does,
// switching on makes one automation, off removes it.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { CliFailed } from "../plugin/src/cli.ts";
import { ANSWER_WITHIN, KEEP_FINISHED_MS, makeJobs } from "../plugin/src/server/jobs.ts";
import { makeMeasureJob } from "../plugin/src/server/measureJob.ts";
import {
  type AutomationEntry,
  type AutomationPorts,
  commandOf,
  readSchedule,
  writeSchedule,
} from "../plugin/src/server/schedule.ts";
import type { MeasureView } from "../plugin/src/rpc.ts";

type Jobs = ReturnType<typeof makeJobs>;

// Runs `body` with jobs forked into a scope that outlives each request.
const withJobs = <A, E>(body: (jobs: Jobs) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(Effect.scope, (scope) =>
        body(makeJobs((effect) => Effect.forkIn(effect, scope))),
      ),
    ).pipe(Effect.provide(TestClock.layer())),
  );

// A request as the RPC runs it, answered once its deadline passed.
const request = <A>(answer: Effect.Effect<A>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(answer);
    yield* TestClock.adjust(ANSWER_WITHIN);
    return { answered: yield* Fiber.join(fiber), fiber };
  });

const outlivesRequest = (jobs: Jobs) =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<boolean>();
    const stored: Array<string> = [];
    // A CLI that takes as long as the test says, then writes its result.
    const slowCli = Deferred.await(release).pipe(
      Effect.andThen(Effect.sync(() => stored.push("measured"))),
      Effect.as("done"),
    );
    const { answered, fiber } = yield* request(jobs.start("slow", slowCli));
    assert.equal(answered._tag, "Running");
    // The request is gone, as a timed-out request or a closed window is.
    yield* Fiber.interrupt(fiber);
    yield* Deferred.succeed(release, true);
    yield* TestClock.adjust("1 second");
    assert.deepEqual(stored, ["measured"]);
    const later = yield* jobs.view(answered.id);
    assert.equal(later?._tag === "Done" ? later.value : null, "done");
  });

const quickAnswers = (jobs: Jobs) =>
  Effect.map(jobs.start("quick", Effect.succeed(42)), (answered) =>
    assert.equal(answered._tag === "Done" ? answered.value : null, 42),
  );

const joinsRunning = (jobs: Jobs) =>
  Effect.gen(function* () {
    let runs = 0;
    const release = yield* Deferred.make<boolean>();
    const work = Effect.sync(() => (runs += 1)).pipe(Effect.andThen(Deferred.await(release)));
    const first = yield* request(jobs.start("decide:r1", work));
    const second = yield* request(jobs.start("decide:r1", work));
    assert.equal(first.answered.id, second.answered.id);
    assert.equal(runs, 1);
  });

const failureKept = (jobs: Jobs) =>
  Effect.gen(function* () {
    const reason = "the worktree has uncommitted changes";
    const failed = yield* jobs.start(
      "clean",
      Effect.fail(new CliFailed({ message: reason, code: 1 })),
    );
    assert.equal(failed._tag === "Failed" ? failed.message : null, reason);
    yield* TestClock.adjust(KEEP_FINISHED_MS + 1);
    assert.equal(yield* jobs.view(failed.id), null);
  });

// Work that broke rather than failed still ends the job, with what broke.
const brokenEnds = (jobs: Jobs) =>
  Effect.gen(function* () {
    const died = yield* jobs.start("clean", Effect.die(new Error("cannot read the plan")));
    assert.deepEqual(died._tag === "Failed" ? died.message : died._tag, "cannot read the plan");
    const stopped = yield* jobs.start("stopped", Effect.interrupt);
    assert.equal(stopped._tag, "Failed");
  });

// Only the owner stops a job (an abort): the acting job of that run, no other.
const stopsOnlyAsked = (jobs: Jobs) =>
  Effect.gen(function* () {
    const never = Effect.never.pipe(Effect.as("never"));
    const { answered: acting } = yield* request(jobs.start("act:r8:continue", never));
    const { answered: other } = yield* request(jobs.start("act:r9:continue", never));
    assert.equal(yield* jobs.stop("act:r8:"), 1);
    const stopped = yield* jobs.view(acting.id);
    assert.equal(stopped?._tag, "Failed");
    assert.equal((yield* jobs.view(other.id))?._tag, "Running");
    // A long run is never stopped by a clock.
    yield* TestClock.adjust("2 hours");
    assert.equal((yield* jobs.view(other.id))?._tag, "Running");
  });

describe("jobs", () => {
  test("an abort stops the run's acting job, and only it; no clock does", () =>
    withJobs(stopsOnlyAsked));
  test("slow work: the request answers at its deadline, the work outlives it and its result stays", () =>
    withJobs(outlivesRequest));
  test("quick work answers done within the request", () => withJobs(quickAnswers));
  test("work under a running key is joined, not run again", () => withJobs(joinsRunning));
  test("a failure keeps its reason; finished jobs are forgotten after a while", () =>
    withJobs(failureKept));
  test("work that breaks or stops ends its job Failed, never Running for good", () =>
    withJobs(brokenEnds));
});

const measured: MeasureView = {
  snapshot: 2,
  takenAt: 100,
  durationSeconds: 80,
  expectedSeconds: 80,
  volume: null,
  categories: [],
  projects: [],
  measuredBytes: 0,
  reclaimableBytes: 0,
  lastPhases: [],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: { id: "mac", label: "Mac" },
  tools: [],
};

const measureOutlivesWindow = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const release = yield* Deferred.make<boolean>();
  const stored: Array<MeasureView> = [];
  const store = Effect.sync(() => stored.push(measured));
  const jobs = makeMeasureJob(
    {
      latest: Effect.succeed(null),
      measure: () => Deferred.await(release).pipe(Effect.andThen(store), Effect.as(measured)),
    },
    (effect) => Effect.forkIn(effect, scope),
  );
  const fiber = yield* Effect.forkChild(jobs.start);
  assert.equal((yield* Fiber.join(fiber))._tag, "Running");
  yield* Fiber.interrupt(fiber);
  yield* Deferred.succeed(release, true);
  for (let turn = 0; turn < 100 && stored.length === 0; turn += 1) yield* Effect.yieldNow;
  assert.deepEqual(stored, [measured]);
  for (let turn = 0; turn < 50; turn += 1) yield* Effect.yieldNow;
  assert.deepEqual(yield* jobs.state, { _tag: "Idle" });
});

describe("the measuring job outlives its request", () => {
  test("measureStart answers at once; the measurement finishes and is stored after the window is gone", () =>
    Effect.runPromise(Effect.scoped(measureOutlivesWindow)));
});

// OpenCode's automations, in memory.
const automations = () => {
  const entries: Array<AutomationEntry> = [];
  let next = 0;
  const created: Array<string> = [];
  const ports: AutomationPorts = {
    list: Effect.sync(() => [...entries]),
    create: (input) =>
      Effect.sync(() => {
        next += 1;
        created.push(input.name);
        entries.push({
          id: `aut_${next}`,
          name: input.name,
          cron: input.cron,
          nextDueAt: 1_000,
          lastRunAt: null,
          lastOutcome: null,
        });
      }),
    remove: (id) =>
      Effect.sync(() => {
        const at = entries.findIndex((entry) => entry.id === id);
        if (at >= 0) entries.splice(at, 1);
      }),
  };
  return { ports, entries, created };
};

const options = { node: "/usr/bin/node", main: "/cli/src/main.ts", config: undefined };

describe("schedules", () => {
  test("reading a schedule never switches it on", async () => {
    const fake = automations();
    for (const kind of ["Run", "Measure"] as const) {
      const view = await Effect.runPromise(readSchedule(fake.ports, kind));
      assert.equal(view.enabled, false);
    }
    assert.deepEqual(fake.created, []);
  });

  test("switching measuring on makes exactly one automation that measures; off removes it", async () => {
    const fake = automations();
    const on = await Effect.runPromise(
      writeSchedule(fake.ports, options, "Measure", { enabled: true, time: "07:15" }),
    );
    await Effect.runPromise(
      writeSchedule(fake.ports, options, "Measure", { enabled: true, time: "08:00" }),
    );
    assert.equal(on.enabled, true);
    assert.equal(on.time, "07:15");
    assert.equal(on.nextDueAt, 1_000);
    assert.equal(fake.entries.length, 1);
    assert.equal(fake.entries[0]?.cron, "0 8 * * *");
    // The daily run's automation is another one, left alone.
    await Effect.runPromise(
      writeSchedule(fake.ports, options, "Run", { enabled: true, time: "12:30" }),
    );
    await Effect.runPromise(
      writeSchedule(fake.ports, options, "Measure", { enabled: false, time: "08:00" }),
    );
    assert.deepEqual(
      fake.entries.map((entry) => entry.name),
      ["Mac cleanup (daily)"],
    );
  });

  test("the measuring automation runs the CLI's read-only measure; the run's runs apply", () => {
    assert.equal(commandOf(options, "Measure"), "'/usr/bin/node' '/cli/src/main.ts' 'measure'");
    assert.match(commandOf(options, "Run"), /'apply' '--new-session'$/);
  });
});
