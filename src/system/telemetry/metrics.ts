// The program's metrics (Effect's Metric, in its default registry) and how a process writes what
// changed since it last wrote: OTLP delta sums and histograms, so that adding every line up gives
// the totals across processes (read.ts).
import { Context, Duration, Effect, Exit, Metric } from "effect";
import {
  AGGREGATION_DELTA,
  attributesOf,
  type HistogramPoint,
  type NumberPoint,
  type OtlpMetric,
} from "./otlp.ts";

const MS_BOUNDS = [5, 25, 100, 250, 1000, 2500, 10_000, 30_000, 120_000, 600_000];

const durationMs = (name: string, description: string) =>
  Metric.histogram(name, { description, boundaries: MS_BOUNDS });

export const METRICS = {
  command: durationMs("oclean.command.duration", "A CLI command, start to exit (ms)"),
  step: durationMs("oclean.step.duration", "A step: verify, act and what it freed (ms)"),
  stepOutcome: Metric.counter("oclean.step.outcomes", {
    description: "Steps run, by how they ended",
    incremental: true,
  }),
  freed: Metric.counter("oclean.step.freed", {
    description: "Bytes the steps freed",
    incremental: true,
  }),
  guardStop: Metric.counter("oclean.guard.stops", {
    description: "Guards that stopped a step, by guard and whether it failed or could not tell",
    incremental: true,
  }),
  phase: durationMs("oclean.measure.phase.duration", "A measure phase (ms)"),
  cliCall: durationMs("oclean.cli.call.duration", "A CLI call from the plugin (ms)"),
} as const;

type Attributes = Readonly<Record<string, string>>;

// Adds one observation of `metric` with these attributes.
export const observe = (
  metric: Metric.Metric<number, unknown>,
  value: number,
  attributes: Attributes,
) => Metric.update(Metric.withAttributes(metric, attributes), value);

export const count = (metric: Metric.Metric<number, unknown>, attributes: Attributes, by = 1) =>
  observe(metric, by, attributes);

// How long `effect` took, observed with attributes read from its exit.
export const timed =
  <A, E>(
    metric: Metric.Metric<number, unknown>,
    attributes: (exit: "ok" | "failed") => Attributes,
  ) =>
  <R>(effect: Effect.Effect<A, E, R>) =>
    Effect.timed(Effect.exit(effect)).pipe(
      Effect.flatMap(([took, exit]) =>
        observe(
          metric,
          Duration.toMillis(took),
          attributes(Exit.isSuccess(exit) ? "ok" : "failed"),
        ).pipe(Effect.andThen(exit)),
      ),
    );

interface Previous {
  readonly count: number;
  readonly sum: number;
  readonly buckets: ReadonlyArray<number>;
}

const byKey = (a: readonly [string, unknown], b: readonly [string, unknown]) =>
  a[0].localeCompare(b[0]);

const keyOf = (id: string, attributes: Attributes | undefined) =>
  `${id}${JSON.stringify(Object.entries(attributes ?? {}).toSorted(byKey))}`;

// Per bucket, how many fell in it (Effect counts each bucket with all below it).
const bucketCounts = (buckets: ReadonlyArray<readonly [number, number]>, total: number) => {
  const counts: Array<number> = [];
  let below = 0;
  for (const [bound, upTo] of buckets) {
    if (bound === Number.POSITIVE_INFINITY) break;
    counts.push(upTo - below);
    below = upTo;
  }
  counts.push(total - below);
  return counts;
};

type Snapshot = Metric.Metric.Snapshot;

interface Times {
  readonly attributes: ReturnType<typeof attributesOf>;
  readonly startTimeUnixNano: string;
  readonly timeUnixNano: string;
}

// A series' change since `before`: what it is now (to remember) and its OTLP metric, null when
// it did not move or is of a kind this program does not use.
const deltaOf = (
  one: Snapshot,
  before: Previous | undefined,
  times: Times,
): { readonly now: Previous; readonly metric: OtlpMetric | null } | null => {
  const described = one.description === undefined ? {} : { description: one.description };
  if (one.type === "Counter") {
    const value = Number(one.state.count);
    const delta = value - (before?.sum ?? 0);
    const point: NumberPoint = { ...times, asDouble: delta };
    const sum = {
      aggregationTemporality: AGGREGATION_DELTA,
      isMonotonic: true,
      dataPoints: [point],
    };
    const now = { count: 0, sum: value, buckets: [] };
    return { now, metric: delta === 0 ? null : { name: one.id, ...described, sum } };
  }
  if (one.type !== "Histogram") return null;
  const { buckets, count: total, sum, min, max } = one.state;
  const counts = bucketCounts(buckets, total);
  const point: HistogramPoint = {
    ...times,
    count: total - (before?.count ?? 0),
    sum: sum - (before?.sum ?? 0),
    bucketCounts: counts.map((n, i) => n - (before?.buckets[i] ?? 0)),
    explicitBounds: buckets
      .map(([bound]) => bound)
      .filter((bound) => bound !== Number.POSITIVE_INFINITY),
    // The extremes so far in this process: the least and most of every point of every process are
    // the extremes over all of them (read.ts), which an interval's own could not be told from.
    min,
    max,
  };
  const histogram = { aggregationTemporality: AGGREGATION_DELTA, dataPoints: [point] };
  const now = { count: total, sum, buckets: counts };
  return {
    now,
    metric: point.count === 0 ? null : { name: one.id, ...described, unit: "ms", histogram },
  };
};

// Metrics of one name as one, with every series' point.
const joined = (known: OtlpMetric, more: OtlpMetric): OtlpMetric => {
  if (known.sum && more.sum) {
    const dataPoints = [...known.sum.dataPoints, ...more.sum.dataPoints];
    return { ...known, sum: { ...known.sum, dataPoints } };
  }
  if (known.histogram && more.histogram) {
    const dataPoints = [...known.histogram.dataPoints, ...more.histogram.dataPoints];
    return { ...known, histogram: { ...known.histogram, dataPoints } };
  }
  return known;
};

// What changed in the registry since the last call: one OTLP metric per name, with a point per
// series that moved.
export const makeDeltas = (startNs: string) => {
  const previous = new Map<string, Previous>();
  let since = startNs;
  return (nowNs: string): ReadonlyArray<OtlpMetric> => {
    const byName = new Map<string, OtlpMetric>();
    for (const one of Metric.snapshotUnsafe(Context.empty())) {
      const key = keyOf(one.id, one.attributes);
      const attributes = attributesOf(Object.entries(one.attributes ?? {}));
      const delta = deltaOf(one, previous.get(key), {
        attributes,
        startTimeUnixNano: since,
        timeUnixNano: nowNs,
      });
      if (delta === null) continue;
      previous.set(key, delta.now);
      const { metric } = delta;
      if (metric === null) continue;
      const known = byName.get(metric.name);
      byName.set(metric.name, known === undefined ? metric : joined(known, metric));
    }
    since = nowNs;
    return [...byName.values()];
  };
};
