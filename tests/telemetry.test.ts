// Local diagnostics (src/system/telemetry): what a process writes is OTLP/JSON a collector could
// read, kept 14 days or 200 MB whichever comes first, and `cleanup debug` reads it back: a run's
// span tree (step → verify → guards, act), its errors with their stacks, metrics summed over
// every process.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "vitest";
import { Effect, Metric, Option, Schema } from "effect";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { ALL } from "../src/domain/records.ts";
import { tracedDriver } from "../src/engine/traced.ts";
import { applyNew } from "../src/workflows/apply.ts";
import { continueRun } from "../src/workflows/consent.ts";
import { fileFor, keptFiles, prune } from "../src/system/telemetry/files.ts";
import {
  CurrentDiagnostics,
  record,
  startDiagnostics,
} from "../src/system/telemetry/diagnostics.ts";
import { LogsRequest, MetricsRequest, TracesRequest } from "../src/system/telemetry/otlp.ts";
import {
  metricSummaries,
  readSpans,
  recentErrors,
  type SpanNode,
  traceOf,
  tracesTagged,
} from "../src/system/telemetry/read.ts";
import { recordedArgs } from "../src/system/telemetry/command.ts";
import { fakeDriver } from "./support/drivers.ts";
import { HOME, measured } from "./support/constants.ts";
import { makeWorld } from "./support/world.ts";
import { deciding } from "./support/decisions.ts";

// The unit tests run with diagnostics off (vitest.config.ts); these are about them.
process.env["OCLEAN_DIAGNOSTICS"] = "1";

const scratch = () => mkdtempSync(join(tmpdir(), "oclean-telemetry-"));

const DAY = 24 * 60 * 60 * 1000;

interface Kept {
  readonly name: string;
  readonly bytes: number;
  readonly ageDays: number;
}

const write = (dir: string, now: number, { name, bytes, ageDays }: Kept) => {
  const path = join(dir, name);
  writeFileSync(path, "x".repeat(bytes));
  const at = (now - ageDays * DAY) / 1000;
  utimesSync(path, at, at);
  return path;
};

describe("retention", () => {
  test("files last written more than 14 days ago go; younger ones and other files stay", () => {
    const dir = scratch();
    const now = Date.parse("2026-12-05T12:00:00Z");
    write(dir, now, { name: "2026-11-20.logs.jsonl", bytes: 10, ageDays: 15 });
    write(dir, now, { name: "2026-11-22.traces.jsonl", bytes: 10, ageDays: 13 });
    write(dir, now, { name: "notes.txt", bytes: 10, ageDays: 40 });
    const removed = prune(dir, now);
    assert.deepEqual(
      removed.map((path) => path.slice(dir.length + 1)),
      ["2026-11-20.logs.jsonl"],
    );
    assert.deepEqual(readdirSync(dir).toSorted(), ["2026-11-22.traces.jsonl", "notes.txt"]);
  });

  test("past the size budget the oldest go first, whatever their age", () => {
    const dir = scratch();
    const now = Date.parse("2026-12-05T12:00:00Z");
    write(dir, now, { name: "2026-12-01.traces.jsonl", bytes: 400, ageDays: 4 });
    write(dir, now, { name: "2026-12-03.traces.jsonl", bytes: 400, ageDays: 2 });
    write(dir, now, { name: "2026-12-05.traces.jsonl", bytes: 400, ageDays: 0 });
    prune(dir, now, { days: 14, bytes: 1000 });
    assert.deepEqual(
      keptFiles(dir).map((file) => file.path.slice(dir.length + 1)),
      ["2026-12-05.traces.jsonl", "2026-12-03.traces.jsonl"],
    );
  });

  test("a process prunes when it starts", () => {
    const dir = scratch();
    write(dir, Date.now(), { name: "2020-01-01.logs.jsonl", bytes: 10, ageDays: 400 });
    startDiagnostics({ dir, service: "test" });
    assert.deepEqual(readdirSync(dir), []);
  });

  test("a config written with --set is recorded by its size only", () => {
    assert.deepEqual(recordedArgs(["config", "--set", '{"secret":1}', "--json"]), [
      "config",
      "--set",
      "<12 characters>",
      "--json",
    ]);
  });
});

const TOOL = AbsolutePath.make(`${HOME}/Library/Caches/tool`);

const flatten = (node: SpanNode): ReadonlyArray<SpanNode> => [
  node,
  ...node.children.flatMap((child) => flatten(child)),
];

const acting = (root: SpanNode) => flatten(root).some((one) => one.name === "act");

const shape = (node: SpanNode): unknown =>
  node.children.length === 0 ? node.name : { [node.name]: node.children.map((one) => shape(one)) };

describe("a run's trace", () => {
  test("a command's span holds each step: its verify (who owns what now, the driver's guards) and its act", async () => {
    const dir = scratch();
    const diagnostics = startDiagnostics({ dir, service: "mac-cleanup-cli" });
    const env = await makeWorld();
    env.world.file = { ...env.world.file, sources: { caches: true } };
    env.world.engine.drivers = [
      tracedDriver(fakeDriver("devToolData", [{ path: TOOL, key: "tool" }])),
    ];
    env.world.engine.sizes.set(TOOL, measured(5_000));
    env.world.engine.host = { home: HOME, trashed: [] };
    const traced = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.withSpan(name),
        Effect.withTracer(diagnostics.tracer),
        Effect.provideService(CurrentDiagnostics, diagnostics),
      );
    const run = await env.run(traced("cleanup apply", applyNew(ALL, { _tag: "Quiet" })));
    const steps = run.steps.filter((step) => step.spec._tag === "DriverAction");
    await env.run(traced("cleanup apply", continueRun(run.run.id, deciding(steps, "Trash"))));
    diagnostics.flush();

    const spans = readSpans(dir);
    const ids = tracesTagged(spans, "oclean.run", `r${run.run.id}`);
    assert.equal(ids.length, 2, "both commands worked on the run");
    const acted = ids
      .map((id) => traceOf(spans, id))
      .find((trace) => trace?.roots.some(acting) === true);
    assert.ok(acted !== undefined && acted !== null);
    const step = acted.roots[0]?.children.find((one) => one.name.startsWith("step "));
    assert.ok(step !== undefined);
    assert.deepEqual(shape(step), {
      [step.name]: [
        {
          verify: [
            "driver devToolData availability",
            "driver devToolData discover",
            { "driver devToolData verify": ["guard NotProtected", "guard SameMedium"] },
          ],
        },
        { act: ["driver devToolData execute"] },
      ],
    });
    assert.equal(step.attributes["outcome"], "Done");
    assert.equal(step.attributes["oclean.run"], `r${run.run.id}`);
    const outcomes = metricSummaries(dir).find((one) => one.name === "oclean.step.outcomes");
    assert.deepEqual(
      outcomes?.series.map((one) => [one.attributes["outcome"], one.attributes["driver"], one.sum]),
      [["Done", "devToolData", 1]],
      "how the step ended is counted",
    );
  });
});

describe("files", () => {
  test("every line is an OTLP/JSON export request; errors carry their whole cause", async () => {
    const dir = scratch();
    const diagnostics = startDiagnostics({ dir, service: "mac-cleanup-cli" });
    class Deep extends Error {}
    const failing = Effect.die(new Deep("the disk said no", { cause: new Error("EACCES") }));
    await Effect.runPromise(
      failing.pipe(
        Effect.tapCause((cause) => record({ severity: "Error", message: "it broke", cause })),
        Effect.withSpan("cleanup measure"),
        Effect.withTracer(diagnostics.tracer),
        Effect.provideService(CurrentDiagnostics, diagnostics),
        Effect.exit,
      ),
    );
    await Effect.runPromise(Metric.update(Metric.counter("test.counter"), 3));
    diagnostics.flush();
    const lines = (signal: "logs" | "traces" | "metrics") =>
      readFileSync(fileFor(dir, signal, Date.now()), "utf8")
        .trim()
        .split("\n");
    for (const line of lines("traces")) {
      assert.ok(
        Option.isSome(Schema.decodeUnknownOption(Schema.fromJsonString(TracesRequest))(line)),
      );
    }
    for (const line of lines("logs")) {
      assert.ok(
        Option.isSome(Schema.decodeUnknownOption(Schema.fromJsonString(LogsRequest))(line)),
      );
    }
    for (const line of lines("metrics")) {
      assert.ok(
        Option.isSome(Schema.decodeUnknownOption(Schema.fromJsonString(MetricsRequest))(line)),
      );
    }
    const [error] = recentErrors(dir, 10);
    assert.equal(error?.message, "it broke");
    assert.match(error?.stack ?? "", /the disk said no/);
    assert.match(error?.stack ?? "", /EACCES/, "the error it was caused by is there too");
    const trace =
      error?.traceId === null || error === undefined
        ? null
        : traceOf(readSpans(dir), error.traceId);
    assert.equal(trace?.status, "error", "the error is in its span's trace");
  });

  test("metrics are deltas: summed over writes and processes they make the totals", async () => {
    const dir = scratch();
    const one = startDiagnostics({ dir, service: "a" });
    const counter = Metric.counter("test.deltas", { incremental: true });
    await Effect.runPromise(Metric.update(counter, 2));
    one.flush();
    await Effect.runPromise(Metric.update(counter, 5));
    one.flush();
    one.flush();
    const total = metricSummaries(dir).find((metric) => metric.name === "test.deltas");
    assert.equal(total?.series[0]?.sum, 7);
  });

  test("a histogram written in deltas keeps its count, sum and extremes", async () => {
    const dir = scratch();
    const one = startDiagnostics({ dir, service: "a" });
    const took = Metric.histogram("test.took", { boundaries: [5, 50] });
    await Effect.runPromise(Metric.update(took, 10));
    one.flush();
    await Effect.runPromise(Metric.update(took, 3));
    await Effect.runPromise(Metric.update(took, 60));
    one.flush();
    const summary = metricSummaries(dir).find((metric) => metric.name === "test.took");
    assert.deepEqual(summary?.series[0], { attributes: {}, count: 3, sum: 73, min: 3, max: 60 });
  });
});
