// The Disk panel's Clean through the plugin's server part: a run of exactly
// the actions the owner chose in the measurement, opened and decided by the
// CLI at once (nothing surveyed again), then acted on by the decide job; a
// measurement too old is refused with the CLI's reason and makes no run; what
// removes for good goes only confirmed. The CLI is the real workflows in a
// test world, its output crossing as JSON, as between processes.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Exit, Fiber, Schema } from "effect";
import { Selection } from "../src/engine/selection.ts";
import { TestClock } from "effect/testing";
import { runJson } from "../src/cli/json.ts";
import { AbsolutePath, MeasureSnapshotId, runIdOf } from "../src/domain/primitives.ts";
import { continueRun } from "../src/workflows/consent.ts";
import { applyFromMeasure } from "../src/workflows/fromMeasure.ts";
import { measure } from "../src/workflows/measure.ts";
import { latestRun } from "../src/workflows/views.ts";
import {
  type CleanPorts,
  cleanFromMeasure,
  type FromMeasureInput,
} from "../plugin/src/server/clean.ts";
import { ANSWER_WITHIN, makeJobs } from "../plugin/src/server/jobs.ts";
import { CliFailed } from "../plugin/src/cli.ts";
import { fakeDriver } from "./support/drivers.ts";
import { HOME, measured } from "./support/constants.ts";
import { makeWorld, START } from "./support/world.ts";
import { overTheWire } from "./support/wire.ts";

type Env = Awaited<ReturnType<typeof makeWorld>>;

const TOOL = AbsolutePath.make(`${HOME}/Library/Caches/tool`);
const OTHER = AbsolutePath.make(`${HOME}/Library/Caches/other`);
const clearTool = `devToolData/tool/ClearCache/${TOOL}`;
const removeTool = `devToolData/tool/Remove/${TOOL}`;

// What the CLI's --selection flag reads (cli/shared.ts selectionFlag).
const readSelection = Schema.decodeUnknownSync(Schema.fromJsonString(Selection));

const flagValues = (args: ReadonlyArray<string>, flag: string) =>
  args.flatMap((arg, at) => (args[at - 1] === flag ? [arg] : []));

// `apply --from-measure` and `apply --continue <run>` (no decisions: act on
// those recorded), as the CLI runs them, on the test world.
const cliOf = (env: Env, calls: Array<string>) => async (args: ReadonlyArray<string>) => {
  calls.push(args.join(" "));
  const [snapshot] = flagValues(args, "--from-measure");
  if (snapshot !== undefined) {
    const view = await env.run(
      applyFromMeasure({
        snapshot: MeasureSnapshotId.make(Number(snapshot)),
        select: flagValues(args, "--selection").flatMap((text) => readSelection(text)),
        confirmDestructive: flagValues(args, "--confirm-destructive"),
        discardChanges: args.includes("--discard-changes"),
        hold: args.includes("--hold"),
      }),
    );
    return runJson(view);
  }
  const [run = ""] = flagValues(args, "--continue");
  const decisions = { decide: [], undecide: [], discardChanges: false, hold: false };
  return runJson(await env.run(continueRun(runIdOf(run), decisions)));
};

const RUNNING = { _tag: "Running", id: "job_1", startedAt: 0 } as const;

// The CLI's failures cross as the server part's CliFailed, with its reason.
const portsOf = (env: Env) => {
  const calls: Array<string> = [];
  const cli = cliOf(env, calls);
  const run = (args: ReadonlyArray<string>) =>
    Effect.tryPromise({
      try: () => cli(args),
      catch: (error) => new CliFailed({ message: String(error), code: null }),
    }).pipe(Effect.map(overTheWire));
  const ports: CleanPorts = {
    cli: run,
    decide: (input) =>
      run(["apply", "--continue", input.run]).pipe(Effect.orDie, Effect.as(RUNNING)),
  };
  return { ports, calls };
};

// A world whose devToolData driver owns two cache folders, measured.
const measuredWorld = async (deeper = false) => {
  const env = await makeWorld();
  env.world.file = { ...env.world.file, sources: { caches: true } };
  env.world.engine.drivers = [
    fakeDriver(
      "devToolData",
      [
        { path: TOOL, key: "tool" },
        { path: OTHER, key: "other" },
      ],
      { deeper },
    ),
  ];
  env.world.engine.sizes.set(TOOL, measured(5_000));
  env.world.engine.sizes.set(OTHER, measured(7_000));
  // What its steps moved to the Trash or deleted, in the order they acted (engine/disposal.ts).
  const acted: Array<AbsolutePath> = [];
  env.world.engine.host = { home: HOME, trashed: acted, removed: acted };
  const view = await env.run(measure);
  return { env, snapshot: view.snapshot };
};

const input = (snapshot: number, extra: Partial<FromMeasureInput> = {}): FromMeasureInput => ({
  snapshot,
  select: [clearTool],
  confirmDestructive: [],
  discardChanges: false,
  ...extra,
});

describe("the Disk panel's Clean", () => {
  test("runs exactly the chosen actions of the measurement, and the job acts on them", async () => {
    const { env, snapshot } = await measuredWorld();
    const { ports, calls } = portsOf(env);
    const started = await Effect.runPromise(cleanFromMeasure(ports, input(snapshot)));
    assert.equal(started.run.steps.length, 1);
    assert.deepEqual(started.selected, [started.run.steps[0]?.ref]);
    assert.deepEqual(calls, [
      `apply --from-measure ${snapshot} --selection ${JSON.stringify([clearTool])} --hold`,
      `apply --continue ${started.run.ref}`,
    ]);
    // Nothing was surveyed again: the run is the measurement's choice.
    const after = await env.run(latestRun);
    assert.deepEqual(
      after?.steps.map((step) => [step.subject, step.state._tag]),
      [[TOOL, "Done"]],
    );
    assert.deepEqual(env.world.engine.host.trashed, [TOOL]);
    await env.dispose();
  });

  test("a measurement older than the bound is refused with the CLI's reason; no run", async () => {
    const { env, snapshot } = await measuredWorld();
    await env.at(START + 25 * 3600);
    const { ports, calls } = portsOf(env);
    const refused = await Effect.runPromiseExit(cleanFromMeasure(ports, input(snapshot)));
    assert.ok(Exit.isFailure(refused));
    assert.match(String(refused.cause), /measure again/);
    assert.ok(calls.every((call) => !call.includes("--continue")));
    assert.equal(await env.run(latestRun), null);
    await env.dispose();
  });

  test("what removes for good goes only confirmed: unconfirmed, the run asks", async () => {
    const { env, snapshot } = await measuredWorld(true);
    const { ports } = portsOf(env);
    const deeper = input(snapshot, { select: [removeTool] });
    const asking = await Effect.runPromise(cleanFromMeasure(ports, deeper));
    assert.deepEqual(
      (asking.run.asks ?? []).map((ask) => [ask.kind, ask.steps]),
      [["Confirm", ["s1"]]],
    );
    assert.deepEqual(env.world.engine.host.trashed, []);
    const confirmed = { ...deeper, confirmDestructive: [removeTool] };
    await Effect.runPromise(cleanFromMeasure(ports, confirmed));
    assert.deepEqual(env.world.engine.host.trashed, [TOOL]);
    await env.dispose();
  });
});

const request = input(1);

// A Clean whose CLI never answers, asked as the RPC asks: within the deadline.
const slowStart = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const jobs = makeJobs((effect) => Effect.forkIn(effect, scope));
  const slow: CleanPorts = { cli: () => Effect.never, decide: () => Effect.succeed(RUNNING) };
  const fiber = yield* Effect.forkChild(
    jobs.start("cleanFromMeasure", cleanFromMeasure(slow, request)),
  );
  yield* TestClock.adjust(ANSWER_WITHIN);
  return yield* Fiber.join(fiber);
});

// A Clean the CLI refuses, run as the RPC runs it: a job.
const refusedStart = (reason: string, decided: Array<string>) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const jobs = makeJobs((effect) => Effect.forkIn(effect, scope));
    const refusing: CleanPorts = {
      cli: () => Effect.fail(new CliFailed({ message: reason, code: 1 })),
      decide: (one) => Effect.sync(() => decided.push(one.run)).pipe(Effect.as(RUNNING)),
    };
    return yield* jobs.start("cleanFromMeasure", cleanFromMeasure(refusing, request));
  });

describe("the clean flow's RPCs answer quickly", () => {
  test("a Clean whose CLI takes long answers by the deadline with the running job", async () => {
    const answered = await Effect.runPromise(
      Effect.scoped(slowStart).pipe(Effect.provide(TestClock.layer())),
    );
    assert.equal(answered._tag, "Running");
  });

  test("a Clean the CLI refuses ends its job Failed with the CLI's reason, deciding nothing", async () => {
    const reason = "measurement 1 is 30 h old, older than 24 h: measure again";
    const decided: Array<string> = [];
    const answered = await Effect.runPromise(
      Effect.scoped(refusedStart(reason, decided)).pipe(Effect.provide(TestClock.layer())),
    );
    assert.deepEqual(answered._tag === "Failed" ? answered.message : answered._tag, reason);
    assert.deepEqual(decided, []);
  });
});
