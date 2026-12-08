// What the diagnostics files say, for `cleanup debug`: the recent errors with their stacks, a
// trace's spans as a tree with timings, and each metric summed over every process that wrote it.
// Lines that do not decode (a file cut short) are passed over.
import { Option, Schema } from "effect";
import { linesOf } from "./files.ts";
import {
  attribute,
  type KeyValue,
  LogsRequest,
  MetricsRequest,
  type OtlpMetric,
  type OtlpSpan,
  SEVERITY,
  SPAN_KIND,
  StatusCode,
  TracesRequest,
  valueText,
} from "./otlp.ts";

const decoded = <S extends Schema.Codec<unknown, string>>(
  schema: S,
  lines: ReadonlyArray<string>,
) => lines.flatMap((line) => Option.toArray(Schema.decodeUnknownOption(schema)(line)));

const recordOf = (attributes: ReadonlyArray<KeyValue>): Record<string, string> =>
  Object.fromEntries(attributes.map((one) => [one.key, valueText(one.value)]));

const msOf = (nanos: string) => Number(BigInt(nanos) / 1_000_000n);

const exactMs = (from: string, to: string) => Number(BigInt(to) - BigInt(from)) / 1e6;

// ---- logs --------------------------------------------------------------------

export interface LoggedError {
  readonly at: number;
  readonly severity: string;
  readonly service: string;
  readonly message: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly stack: string | null;
  readonly traceId: string | null;
}

const EXCEPTION = new Set(["exception.stacktrace"]);

type LogsResource = LogsRequest["resourceLogs"][number];

const errorsOf = (resource: LogsResource): Array<LoggedError> => {
  const service = attribute(resource.resource.attributes, "service.name") ?? "";
  return resource.scopeLogs
    .flatMap((scope) => scope.logRecords)
    .filter((one) => one.severityNumber >= SEVERITY.Warn)
    .map((one) => ({
      at: msOf(one.timeUnixNano),
      severity: one.severityText,
      service,
      message: valueText(one.body),
      attributes: recordOf(one.attributes.filter((kv) => !EXCEPTION.has(kv.key))),
      stack: attribute(one.attributes, "exception.stacktrace"),
      traceId: one.traceId ?? null,
    }));
};

// The log records at Warn or above, the newest first.
export const recentErrors = (dir: string, limit: number): ReadonlyArray<LoggedError> =>
  decoded(Schema.fromJsonString(LogsRequest), linesOf(dir, "logs"))
    .flatMap((request) => request.resourceLogs)
    .flatMap((resource) => errorsOf(resource))
    .toSorted((a, b) => b.at - a.at)
    .slice(0, limit);

// ---- traces --------------------------------------------------------------------

export interface SpanNode {
  readonly name: string;
  readonly service: string;
  readonly spanId: string;
  readonly startedAt: number;
  // From the trace's start.
  readonly offsetMs: number;
  readonly durationMs: number;
  readonly status: "ok" | "error" | "unset";
  readonly message: string | null;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: ReadonlyArray<SpanNode>;
}

export interface TraceView {
  readonly traceId: string;
  readonly name: string;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly status: SpanNode["status"];
  readonly roots: ReadonlyArray<SpanNode>;
}

interface Spanned {
  readonly span: OtlpSpan;
  readonly service: string;
  // The version of oclean that wrote it.
  readonly version: string;
}

type SpansResource = TracesRequest["resourceSpans"][number];

const spannedOf = (resource: SpansResource): Array<Spanned> => {
  const service = attribute(resource.resource.attributes, "service.name") ?? "";
  const version = attribute(resource.resource.attributes, "service.version") ?? "";
  return resource.scopeSpans
    .flatMap((scope) => scope.spans)
    .map((span) => ({ span, service, version }));
};

export const readSpans = (dir: string): ReadonlyArray<Spanned> =>
  decoded(Schema.fromJsonString(TracesRequest), linesOf(dir, "traces"))
    .flatMap((request) => request.resourceSpans)
    .flatMap((resource) => spannedOf(resource));

const statusOf = (code: number): SpanNode["status"] => {
  if (code === StatusCode.Error) return "error";
  return code === StatusCode.Ok ? "ok" : "unset";
};

const byStart = (a: Spanned, b: Spanned) =>
  Number(BigInt(a.span.startTimeUnixNano) - BigInt(b.span.startTimeUnixNano));

// Each span's children by its id; "" holds the roots.
const childrenOf = (mine: ReadonlyArray<Spanned>) => {
  const ids = new Set(mine.map((one) => one.span.spanId));
  const children = new Map<string, Array<Spanned>>();
  for (const one of mine.toSorted(byStart)) {
    const parent = one.span.parentSpanId;
    const key = parent !== undefined && ids.has(parent) ? parent : "";
    children.set(key, [...(children.get(key) ?? []), one]);
  }
  return children;
};

const nodeOf = (
  { span, service }: Spanned,
  start: string,
  children: ReadonlyMap<string, ReadonlyArray<Spanned>>,
): SpanNode => ({
  name: span.name,
  service,
  spanId: span.spanId,
  startedAt: msOf(span.startTimeUnixNano),
  offsetMs: exactMs(start, span.startTimeUnixNano),
  durationMs: exactMs(span.startTimeUnixNano, span.endTimeUnixNano),
  status: statusOf(span.status.code),
  message: span.status.message ?? null,
  attributes: recordOf(span.attributes),
  children: (children.get(span.spanId) ?? []).map((child) => nodeOf(child, start, children)),
});

// One trace's spans as trees: a span whose parent is not in it (the plugin's, written by a
// process that has not flushed yet) is a root.
export const traceOf = (spans: ReadonlyArray<Spanned>, traceId: string): TraceView | null => {
  const mine = spans.filter((one) => one.span.traceId === traceId).toSorted(byStart);
  const first = mine[0];
  if (first === undefined) return null;
  const start = first.span.startTimeUnixNano;
  const children = childrenOf(mine);
  const roots = (children.get("") ?? []).map((root) => nodeOf(root, start, children));
  const end = Math.max(...roots.map((root) => root.offsetMs + root.durationMs));
  const shown = roots[0];
  return {
    traceId,
    name: shown?.name ?? "",
    startedAt: shown?.startedAt ?? 0,
    durationMs: end,
    status: roots.some((root) => root.status === "error") ? "error" : (shown?.status ?? "unset"),
    roots,
  };
};

// The traces a span of names the run (`r12`) or measurement (`3`) by its tag, the newest first.
export const tracesTagged = (
  spans: ReadonlyArray<Spanned>,
  tag: "oclean.run" | "oclean.measure",
  value: string,
): ReadonlyArray<string> => {
  const newest = new Map<string, bigint>();
  for (const { span } of spans) {
    if (attribute(span.attributes, tag) !== value) continue;
    const at = BigInt(span.startTimeUnixNano);
    if ((newest.get(span.traceId) ?? 0n) < at) newest.set(span.traceId, at);
  }
  return [...newest].toSorted((a, b) => Number(b[1] - a[1])).map(([id]) => id);
};

// A command's span or the plugin's call to it: what starts a trace.
const ENTRY: ReadonlySet<number> = new Set([SPAN_KIND.server, SPAN_KIND.client]);

// The newest traces, by when their command started; `skip` leaves some out by name. A command
// still running has written only the spans that ended: it is listed once it ends.
export const recentTraces = (
  spans: ReadonlyArray<Spanned>,
  limit: number,
  skip: (name: string) => boolean,
): ReadonlyArray<string> => {
  const ids = new Set(spans.map(({ span }) => span.spanId));
  const started = new Map<string, bigint>();
  for (const { span } of spans) {
    if (!ENTRY.has(span.kind)) continue;
    if (span.parentSpanId !== undefined && ids.has(span.parentSpanId)) continue;
    if (skip(span.name)) continue;
    started.set(span.traceId, BigInt(span.startTimeUnixNano));
  }
  return [...started]
    .toSorted((a, b) => Number(b[1] - a[1]))
    .slice(0, limit)
    .map(([id]) => id);
};

// ---- metrics -------------------------------------------------------------------

export interface Series {
  readonly attributes: Readonly<Record<string, string>>;
  // Observations (a histogram), or null for a counter.
  readonly count: number | null;
  readonly sum: number;
  readonly min: number | null;
  readonly max: number | null;
}

export interface MetricSummary {
  readonly name: string;
  readonly unit: string | null;
  readonly description: string | null;
  readonly series: ReadonlyArray<Series>;
}

const merge = (into: Series | undefined, add: Series): Series => {
  if (into === undefined) return add;
  const least = [into.min, add.min].filter((one): one is number => one !== null);
  const most = [into.max, add.max].filter((one): one is number => one !== null);
  return {
    attributes: into.attributes,
    count: into.count === null || add.count === null ? null : into.count + add.count,
    sum: into.sum + add.sum,
    min: least.length === 0 ? null : Math.min(...least),
    max: most.length === 0 ? null : Math.max(...most),
  };
};

// A metric's points as series: a counter's sum, a histogram's count, sum and extremes.
const pointsOf = (metric: OtlpMetric): ReadonlyArray<Series> => [
  ...(metric.sum?.dataPoints ?? []).map((point) => ({
    attributes: recordOf(point.attributes),
    count: null,
    sum: point.asDouble,
    min: null,
    max: null,
  })),
  ...(metric.histogram?.dataPoints ?? []).map((point) => ({
    attributes: recordOf(point.attributes),
    count: point.count,
    sum: point.sum,
    min: point.min ?? null,
    max: point.max ?? null,
  })),
];

const seriesKey = (attributes: Readonly<Record<string, string>>) =>
  JSON.stringify(Object.entries(attributes).toSorted((a, b) => a[0].localeCompare(b[0])));

interface Summing {
  readonly summary: Omit<MetricSummary, "series">;
  readonly series: Map<string, Series>;
}

// Every metric, each series summed over the deltas every process wrote.
export const metricSummaries = (dir: string): ReadonlyArray<MetricSummary> => {
  const byName = new Map<string, Summing>();
  const metrics = decoded(Schema.fromJsonString(MetricsRequest), linesOf(dir, "metrics"))
    .flatMap((request) => request.resourceMetrics)
    .flatMap((resource) => resource.scopeMetrics)
    .flatMap((scope) => scope.metrics);
  for (const metric of metrics) {
    const entry = byName.get(metric.name) ?? {
      summary: {
        name: metric.name,
        unit: metric.unit ?? null,
        description: metric.description ?? null,
      },
      series: new Map<string, Series>(),
    };
    byName.set(metric.name, entry);
    for (const point of pointsOf(metric)) {
      const key = seriesKey(point.attributes);
      entry.series.set(key, merge(entry.series.get(key), point));
    }
  }
  return [...byName.values()]
    .map(({ summary, series }) => ({
      name: summary.name,
      unit: summary.unit,
      description: summary.description,
      series: [...series.values()],
    }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
};
