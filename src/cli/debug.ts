// `cleanup debug`: what the local diagnostics say (system/telemetry). With nothing else, the recent
// errors, the recent commands and every metric; `--run r12`, `--measure 3` or `--trace <id>`: the
// span trees of the traces that worked on it, with their errors. Reads only the files; never sent.
import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { RunRef } from "../domain/primitives.ts";
import { Place } from "../system/Place.ts";
import {
  type LoggedError,
  type MetricSummary,
  metricSummaries,
  readSpans,
  recentErrors,
  recentTraces,
  traceOf,
  tracesTagged,
  type TraceView,
} from "../system/telemetry/read.ts";
import { renderDebug } from "./debugText.ts";
import { runAndPrint } from "./shared.ts";

export interface DebugView {
  // Where the files are.
  readonly logs: string;
  // Null when not asked for.
  readonly errors: ReadonlyArray<LoggedError> | null;
  readonly traces: ReadonlyArray<TraceView>;
  readonly metrics: ReadonlyArray<MetricSummary> | null;
  // Whether `traces` are whole trees (asked for by run, measurement or id) or only their roots.
  readonly trees: boolean;
}

export interface DebugInput {
  readonly run: Option.Option<string>;
  readonly measure: Option.Option<number>;
  readonly trace: Option.Option<string>;
  readonly errors: boolean;
  readonly metrics: boolean;
  readonly limit: number;
}

const rootsOnly = (trace: TraceView): TraceView => ({
  ...trace,
  roots: trace.roots.map((root) => ({ ...root, children: [] })),
});

const isDebug = (name: string) => name === "cleanup debug";

// The traces asked for by what they worked on, or null when none was named.
const askedTraces = (input: DebugInput, spans: ReturnType<typeof readSpans>) => {
  if (Option.isSome(input.trace)) return [input.trace.value];
  if (Option.isSome(input.run)) return tracesTagged(spans, "oclean.run", input.run.value);
  if (Option.isSome(input.measure)) {
    return tracesTagged(spans, "oclean.measure", String(input.measure.value));
  }
  return null;
};

export const debugView = (input: DebugInput) =>
  Effect.map(Effect.service(Place), ({ logs }): DebugView => {
    const spans = readSpans(logs);
    const asked = askedTraces(input, spans);
    if (asked !== null) {
      const traces = asked.flatMap((id) =>
        Option.toArray(Option.fromNullishOr(traceOf(spans, id))),
      );
      const ids = new Set(traces.map((trace) => trace.traceId));
      const errors = recentErrors(logs, Number.MAX_SAFE_INTEGER).filter(
        (one) => one.traceId !== null && ids.has(one.traceId),
      );
      return { logs, errors, traces: traces.slice(0, input.limit), metrics: null, trees: true };
    }
    const all = !input.errors && !input.metrics;
    const recent = all
      ? recentTraces(spans, input.limit, isDebug).flatMap((id) =>
          Option.toArray(Option.fromNullishOr(traceOf(spans, id))).map((trace) => rootsOnly(trace)),
        )
      : [];
    return {
      logs,
      errors: all || input.errors ? recentErrors(logs, input.limit) : null,
      traces: recent,
      metrics: all || input.metrics ? metricSummaries(logs) : null,
      trees: false,
    };
  });

export const debugCommand = Command.make(
  "debug",
  {
    run: Flag.optional(Flag.String("run").pipe(Flag.withSchema(RunRef))).pipe(
      Flag.withDescription("The span trees of the traces that worked on this run (r12)"),
    ),
    measure: Flag.optional(Flag.Int("measure")).pipe(
      Flag.withDescription("The span trees of the traces that took or used this measurement"),
    ),
    trace: Flag.optional(Flag.String("trace")).pipe(
      Flag.withDescription("One trace's span tree, by its id"),
    ),
    errors: Flag.Boolean("errors").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Only the recent errors and warnings, with their stack traces"),
    ),
    metrics: Flag.Boolean("metrics").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Only the metrics, summed over every command that wrote them"),
    ),
    limit: Flag.Int("limit").pipe(
      Flag.withDefault(10),
      Flag.withDescription("How many errors and traces to show (default 10)"),
    ),
  },
  (input) =>
    // Needs no config and no database: only the state folder.
    runAndPrint(
      debugView(input),
      { text: renderDebug, json: (view) => view },
      { layer: () => Place.layer },
    ),
).pipe(
  Command.withDescription(
    "What the local diagnostics say: recent errors with stack traces, a run's or measurement's span tree with timings, metric summaries",
  ),
);
