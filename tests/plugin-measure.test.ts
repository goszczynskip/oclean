// Measuring from the plugin: only the owner starts it (nothing measures on
// its own, as the plugin starts or a window opens the panel), one job at a
// time that outlives its request, the phases the CLI reports (several at
// once), a failure that stays visible with its phases, and the time a job is
// expected to take. Then the words the window shows for it.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Deferred, Effect, Fiber, Option, Schema } from "effect";
import { CliFailed } from "../plugin/src/cli.ts";
import { aboutDuration, elapsed, isStale, shortSize } from "../plugin/src/gui/measureModel.ts";
import type { MeasureView } from "../plugin/src/rpc.ts";
import { progressOf, splitLines } from "../plugin/src/server/measure.ts";
import { makeMeasureJob, type MeasurePorts } from "../plugin/src/server/measureJob.ts";
import { MeasureEvent } from "../src/domain/measurePhase.ts";
import { volumeOf } from "./support/volume.ts";
import { GB } from "../src/text/bytes.ts";

const view = (extra: Partial<MeasureView> = {}): MeasureView => ({
  snapshot: 1,
  takenAt: Math.floor(Date.now() / 1000),
  durationSeconds: 75,
  expectedSeconds: 75,
  volume: volumeOf(500 * GB, 187 * GB),
  categories: [],
  projects: [],
  measuredBytes: 0,
  reclaimableBytes: 12 * GB,
  lastPhases: [],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: { id: "mac", label: "Mac" },
  tools: [],
  ...extra,
});

interface Fake {
  readonly ports: MeasurePorts;
  // How many times the CLI was asked to measure.
  readonly measured: () => number;
  // How many phases it reported so far.
  readonly reported: () => number;
}

interface Script {
  readonly latest: MeasureView | null;
  readonly outcome: Effect.Effect<MeasureView, CliFailed>;
  readonly events?: ReadonlyArray<MeasureEvent>;
}

// A CLI that reports its phases, then waits for `release` and gives the outcome.
const fakeCli = (script: Script, release: Deferred.Deferred<boolean>): Fake => {
  let count = 0;
  let reported = 0;
  const events = script.events ?? [];
  return {
    measured: () => count,
    reported: () => reported,
    ports: {
      latest: Effect.succeed(script.latest),
      measure: (onEvent) =>
        Effect.gen(function* () {
          count += 1;
          for (const event of events) onEvent(event);
          reported = events.length;
          yield* Deferred.await(release);
          return yield* script.outcome;
        }),
    },
  };
};

interface JobEnv {
  readonly jobs: ReturnType<typeof makeMeasureJob>;
  readonly fake: Fake;
  // Lets the fake CLI finish, and waits for the job to settle.
  readonly finish: Effect.Effect<void>;
}

// Runs `body` with a job over the scripted CLI.
const withJob = <A, E>(script: Script, body: (env: JobEnv) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scope = yield* Effect.scope;
        const release = yield* Deferred.make<boolean>();
        const fake = fakeCli(script, release);
        const fibers: Array<Fiber.Fiber<unknown, unknown>> = [];
        const keep = (fiber: Fiber.Fiber<unknown, unknown>) =>
          Effect.sync(() => fibers.push(fiber));
        const jobs = makeMeasureJob(fake.ports, (effect) =>
          Effect.forkIn(effect, scope).pipe(Effect.tap(keep)),
        );
        const finish = Deferred.succeed(release, true).pipe(
          Effect.andThen(Effect.suspend(() => Effect.forEach(fibers, Fiber.await))),
          Effect.asVoid,
        );
        return yield* body({ jobs, fake, finish });
      }),
    ),
  );

// Lets forked fibers run until `done` holds.
const until = (done: () => boolean) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 100 && !done(); turn += 1) yield* Effect.yieldNow;
  });

const nothingUntilAsked = ({ jobs, fake }: JobEnv) =>
  Effect.gen(function* () {
    assert.deepEqual(yield* jobs.state, { _tag: "Idle" });
    yield* until(() => false);
    assert.deepEqual(yield* jobs.state, { _tag: "Idle" });
    assert.equal(fake.measured(), 0);
  });

// What the CLI reports: its two phases, the volume done while the engine's
// survey goes on.
const events: ReadonlyArray<MeasureEvent> = [
  {
    _tag: "Plan",
    phases: [
      { id: "volume", label: "Disk", tool: null, skipped: null },
      { id: "survey", label: "Owners", tool: null, skipped: null },
    ],
  },
  { _tag: "Started", id: "volume", at: 10 },
  { _tag: "Started", id: "survey", at: 11 },
  {
    _tag: "Finished",
    id: "volume",
    at: 40,
    durationMs: 30,
    status: "Done",
    summary: "187 GB free",
  },
];

const phasesSoFar = [
  {
    id: "volume",
    label: "Disk",
    tool: null,
    state: { _tag: "Done", durationMs: 30, summary: "187 GB free" },
  },
  { id: "survey", label: "Owners", tool: null, state: { _tag: "Running", since: 11 } },
];

const oneAtATime = ({ jobs, fake, finish }: JobEnv) =>
  Effect.gen(function* () {
    const first = yield* jobs.start;
    assert.equal(first._tag, "Running");
    assert.deepEqual(first._tag === "Running" ? first.phases : null, []);
    yield* until(() => fake.reported() > 0);
    const second = yield* jobs.start;
    // Every phase as reported, and what the newest measurements say it takes
    // (not what the newest one took).
    assert.deepEqual(second, { ...first, phases: phasesSoFar });
    assert.equal(second._tag === "Running" ? second.expectedMs : null, 60_000);
    yield* finish;
    assert.equal(fake.measured(), 1);
    assert.deepEqual(yield* jobs.state, { _tag: "Idle" });
  });

const failureStays = ({ jobs, finish }: JobEnv) =>
  Effect.gen(function* () {
    yield* jobs.start;
    yield* finish;
    const failed = yield* jobs.state;
    assert.equal(failed._tag === "Failed" ? failed.message : null, "mo clean --dry-run failed");
    // Its phases as they were when it failed.
    assert.deepEqual(failed._tag === "Failed" ? failed.phases : null, phasesSoFar);
    assert.equal((yield* jobs.start)._tag, "Running");
  });

const expectsNothing = ({ jobs }: JobEnv) =>
  Effect.map(jobs.start, (job) => {
    assert.equal(job._tag, "Running");
    assert.equal(job._tag === "Running" ? job.expectedMs : undefined, null);
  });

describe("measuring job", () => {
  test("nothing measures until asked: having the job and reading it runs no tool", () =>
    withJob({ latest: view(), outcome: Effect.succeed(view()) }, nothingUntilAsked));

  test("one job at a time: a second start returns the running one, the CLI runs once", () =>
    withJob(
      {
        latest: view({ expectedSeconds: 60 }),
        outcome: Effect.succeed(view()),
        events,
      },
      oneAtATime,
    ));

  test("a failed measurement stays visible with the CLI's reason until the next start", () =>
    withJob(
      {
        latest: null,
        outcome: Effect.fail(new CliFailed({ message: "mo clean --dry-run failed", code: 1 })),
        events,
      },
      failureStays,
    ));

  test("before any measurement was timed, a job is expected to take no particular time", async () => {
    await withJob({ latest: null, outcome: Effect.succeed(view()) }, expectsNothing);
  });
});

describe("measure progress", () => {
  const encode = Schema.encodeSync(Schema.fromJsonString(MeasureEvent));

  test("the plugin reads every event the CLI writes", () => {
    const cli: ReadonlyArray<MeasureEvent> = [
      {
        _tag: "Plan",
        phases: [{ id: "survey", label: "Owners", tool: null, skipped: null }],
      },
      { _tag: "Started", id: "survey", at: 1_000 },
      {
        _tag: "Finished",
        id: "survey",
        at: 81_000,
        durationMs: 80_000,
        status: "Done",
        summary: "12.0 GB",
      },
      {
        _tag: "Finished",
        id: "volume",
        at: 1_000,
        durationMs: 0,
        status: "Failed",
        summary: "diskutil: not available",
      },
    ];
    for (const event of cli) assert.deepEqual(progressOf(encode(event)), Option.some(event));
  });

  test("anything else on stderr is what the CLI said, not an event", () => {
    assert.ok(Option.isNone(progressOf("cleanup: there is no config")));
    assert.ok(Option.isNone(progressOf('{"_tag":"Lunch"}')));
    assert.ok(Option.isNone(progressOf('{"phase":"Volume"}')));
    assert.ok(Option.isNone(progressOf("")));
  });

  test("lines are taken whole; a partial one waits for the rest", () => {
    assert.deepEqual(splitLines('{"_tag":"Started"}\n{"_t'), {
      lines: ['{"_tag":"Started"}'],
      rest: '{"_t',
    });
    assert.deepEqual(splitLines("a\nb\n"), { lines: ["a", "b"], rest: "" });
  });
});

describe("measure words", () => {
  test("sizes are short enough for the titlebar", () => {
    assert.equal(shortSize(187 * GB), "187 GB");
    assert.equal(shortSize(1.5 * GB), "1.5 GB");
    assert.equal(shortSize(300 * 1000 ** 2), "300 MB");
  });

  test("durations read as a person says them", () => {
    assert.equal(aboutDuration(90_000), "about 1½ min");
    assert.equal(aboutDuration(40_000), "about 40 s");
    assert.equal(aboutDuration(120_000), "about 2 min");
    assert.equal(aboutDuration(600_000), "about 10 min");
    assert.equal(elapsed(65_400), "1:05");
  });

  test("a measurement a day old is stale", () => {
    assert.equal(isStale(0, 86_399), false);
    assert.equal(isStale(0, 86_400), true);
  });
});
