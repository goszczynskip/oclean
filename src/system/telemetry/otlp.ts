// The shapes of OTLP/JSON (opentelemetry-proto, JSON encoding): each line of a diagnostics file is
// one export request, the very body an OpenTelemetry Collector's `otlpjsonfile` receiver or a local
// Jaeger reads. Only the fields this program writes, and only the ones `cleanup debug` reads back
// are decoded (read.ts).
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Cause, Exit, Option, Schema, type Tracer } from "effect";

export const AnyValue = Schema.Struct({
  stringValue: Schema.optionalKey(Schema.String),
  intValue: Schema.optionalKey(Schema.String),
  doubleValue: Schema.optionalKey(Schema.Number),
  boolValue: Schema.optionalKey(Schema.Boolean),
});
export type AnyValue = typeof AnyValue.Type;

export const KeyValue = Schema.Struct({ key: Schema.String, value: AnyValue });
export type KeyValue = typeof KeyValue.Type;

const Attributes = Schema.Array(KeyValue);

// A value as an attribute: what is not a string, number or boolean is written as JSON.
export const anyValue = (value: unknown): AnyValue => {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "bigint") return { intValue: value.toString() };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  }
  return { stringValue: JSON.stringify(value) ?? String(value) };
};

export const attributesOf = (entries: Iterable<readonly [string, unknown]>): Array<KeyValue> =>
  [...entries].map(([key, value]) => ({ key, value: anyValue(value) }));

// An attribute's value as text, whatever its kind.
export const valueText = (value: AnyValue): string =>
  value.stringValue ??
  value.intValue ??
  (value.doubleValue === undefined ? undefined : String(value.doubleValue)) ??
  (value.boolValue === undefined ? "" : String(value.boolValue));

export const attribute = (attributes: ReadonlyArray<KeyValue>, key: string): string | null => {
  const found = attributes.find((one) => one.key === key);
  return found === undefined ? null : valueText(found.value);
};

export const Resource = Schema.Struct({ attributes: Attributes });
export type Resource = typeof Resource.Type;

const SCOPE = { name: "mac-cleanup" };

// ---- traces ------------------------------------------------------------------

export const StatusCode = { Unset: 0, Ok: 1, Error: 2 } as const;

export const SPAN_KIND: Readonly<Record<Tracer.SpanKind, number>> = {
  internal: 1,
  server: 2,
  client: 3,
  producer: 4,
  consumer: 5,
};

export const SpanEvent = Schema.Struct({
  name: Schema.String,
  timeUnixNano: Schema.String,
  attributes: Attributes,
});
export type SpanEvent = typeof SpanEvent.Type;

export const OtlpSpan = Schema.Struct({
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.optionalKey(Schema.String),
  name: Schema.String,
  kind: Schema.Number,
  startTimeUnixNano: Schema.String,
  endTimeUnixNano: Schema.String,
  attributes: Attributes,
  events: Schema.Array(SpanEvent),
  status: Schema.Struct({ code: Schema.Number, message: Schema.optionalKey(Schema.String) }),
});
export type OtlpSpan = typeof OtlpSpan.Type;

// A failure as the `exception` events OpenTelemetry names: type, message and the stack, with
// the causes Effect chained to it.
export const exceptionEvents = (cause: Cause.Cause<unknown>, at: string): Array<SpanEvent> =>
  Cause.prettyErrors(cause, { includeCauseInStack: true }).map((error) => ({
    name: "exception",
    timeUnixNano: at,
    attributes: attributesOf([
      ["exception.type", error.name],
      ["exception.message", error.message],
      ["exception.stacktrace", error.stack ?? error.message],
    ]),
  }));

const statusOf = (exit: Exit.Exit<unknown, unknown>, at: string) => {
  if (Exit.isSuccess(exit)) return { status: { code: StatusCode.Ok }, events: [] };
  if (Cause.hasInterruptsOnly(exit.cause)) {
    return { status: { code: StatusCode.Unset, message: "interrupted" }, events: [] };
  }
  const events = exceptionEvents(exit.cause, at);
  const message = events
    .map((event) => attribute(event.attributes, "exception.message") ?? "")
    .join("; ");
  return { status: { code: StatusCode.Error, message }, events };
};

const parentIdOf = (span: Tracer.NativeSpan) =>
  Option.match(span.parent, {
    onNone: () => ({}),
    onSome: (parent) => ({ parentSpanId: parent.spanId }),
  });

// An ended span as OTLP/JSON; null while it runs.
export const otlpSpan = (span: Tracer.NativeSpan): OtlpSpan | null => {
  if (span.status._tag !== "Ended") return null;
  const end = String(span.status.endTime);
  const { status, events } = statusOf(span.status.exit, end);
  const own = span.events.map(([name, at, attributes]) => ({
    name,
    timeUnixNano: String(at),
    attributes: attributesOf(Object.entries(attributes ?? {})),
  }));
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    ...parentIdOf(span),
    name: span.name,
    kind: SPAN_KIND[span.kind],
    startTimeUnixNano: String(span.status.startTime),
    endTimeUnixNano: end,
    attributes: attributesOf(span.attributes),
    events: [...own, ...events],
    status,
  };
};

export const TracesRequest = Schema.Struct({
  resourceSpans: Schema.Array(
    Schema.Struct({
      resource: Resource,
      scopeSpans: Schema.Array(Schema.Struct({ spans: Schema.Array(OtlpSpan) })),
    }),
  ),
});
export type TracesRequest = typeof TracesRequest.Type;

export const tracesRequest = (resource: Resource, spans: ReadonlyArray<OtlpSpan>) => ({
  resourceSpans: [{ resource, scopeSpans: [{ scope: SCOPE, spans }] }],
});

// ---- logs --------------------------------------------------------------------

export const LogRecord = Schema.Struct({
  timeUnixNano: Schema.String,
  severityNumber: Schema.Number,
  severityText: Schema.String,
  body: AnyValue,
  attributes: Attributes,
  traceId: Schema.optionalKey(Schema.String),
  spanId: Schema.optionalKey(Schema.String),
});
export type LogRecord = typeof LogRecord.Type;

export const LogsRequest = Schema.Struct({
  resourceLogs: Schema.Array(
    Schema.Struct({
      resource: Resource,
      scopeLogs: Schema.Array(Schema.Struct({ logRecords: Schema.Array(LogRecord) })),
    }),
  ),
});
export type LogsRequest = typeof LogsRequest.Type;

export const logsRequest = (resource: Resource, logRecords: ReadonlyArray<LogRecord>) => ({
  resourceLogs: [{ resource, scopeLogs: [{ scope: SCOPE, logRecords }] }],
});

// OpenTelemetry's severity numbers.
export const SEVERITY = { Trace: 1, Debug: 5, Info: 9, Warn: 13, Error: 17, Fatal: 21 } as const;
export type Severity = keyof typeof SEVERITY;

// ---- metrics -------------------------------------------------------------------

export const AGGREGATION_DELTA = 1;

export const NumberPoint = Schema.Struct({
  attributes: Attributes,
  startTimeUnixNano: Schema.String,
  timeUnixNano: Schema.String,
  asDouble: Schema.Number,
});
export type NumberPoint = typeof NumberPoint.Type;

export const HistogramPoint = Schema.Struct({
  attributes: Attributes,
  startTimeUnixNano: Schema.String,
  timeUnixNano: Schema.String,
  count: Schema.Number,
  sum: Schema.Number,
  bucketCounts: Schema.Array(Schema.Number),
  explicitBounds: Schema.Array(Schema.Number),
  min: Schema.optionalKey(Schema.Number),
  max: Schema.optionalKey(Schema.Number),
});
export type HistogramPoint = typeof HistogramPoint.Type;

export const OtlpMetric = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  unit: Schema.optionalKey(Schema.String),
  sum: Schema.optionalKey(
    Schema.Struct({
      aggregationTemporality: Schema.Number,
      isMonotonic: Schema.Boolean,
      dataPoints: Schema.Array(NumberPoint),
    }),
  ),
  histogram: Schema.optionalKey(
    Schema.Struct({
      aggregationTemporality: Schema.Number,
      dataPoints: Schema.Array(HistogramPoint),
    }),
  ),
});
export type OtlpMetric = typeof OtlpMetric.Type;

export const MetricsRequest = Schema.Struct({
  resourceMetrics: Schema.Array(
    Schema.Struct({
      resource: Resource,
      scopeMetrics: Schema.Array(Schema.Struct({ metrics: Schema.Array(OtlpMetric) })),
    }),
  ),
});
export type MetricsRequest = typeof MetricsRequest.Type;

export const metricsRequest = (resource: Resource, metrics: ReadonlyArray<OtlpMetric>) => ({
  resourceMetrics: [{ resource, scopeMetrics: [{ scope: SCOPE, metrics }] }],
});
