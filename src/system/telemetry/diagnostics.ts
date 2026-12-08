// A process's diagnostics: its spans (an Effect Tracer), its log records (an Effect Logger, and
// `write` for code outside Effect) and its metrics' deltas, appended as OTLP/JSON lines to the
// files files.ts lays out. Local only: nothing is sent anywhere, and no exporter that could is
// built (tests/telemetry-no-network.test.ts). What is past the retention is pruned when it starts.
// OCLEAN_DIAGNOSTICS=0 turns it off (the unit tests do, vitest.config.ts).
import { constVoid } from "effect/Function";
import { Cause, Context, Effect, Logger, type LogLevel, Option, References, Tracer } from "effect";
import { ownVersion } from "../../ownFiles.ts";
import { appendLines, fileFor, prune, type Retention, RETENTION } from "./files.ts";
import { makeDeltas } from "./metrics.ts";
import {
  attributesOf,
  exceptionEvents,
  type LogRecord,
  logsRequest,
  metricsRequest,
  type OtlpSpan,
  otlpSpan,
  type Resource,
  SEVERITY,
  type Severity,
  tracesRequest,
} from "./otlp.ts";

export interface DiagnosticsOptions {
  // The folder the files go in: the Place's `logs`.
  readonly dir: string;
  // Who writes: "mac-cleanup-cli", "mac-cleanup-plugin".
  readonly service: string;
  readonly retention?: Retention;
  // How often buffered records are written while the process runs.
  readonly flushEveryMs?: number;
}

export interface LogEntry {
  readonly severity: Severity;
  readonly message: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
  // What failed, with its stack: an Effect cause, or something thrown.
  readonly cause?: Cause.Cause<unknown>;
  readonly traceId?: string;
  readonly spanId?: string;
}

export interface Diagnostics {
  readonly enabled: boolean;
  readonly tracer: Tracer.Tracer;
  readonly logger: Logger.Logger<unknown, void>;
  readonly write: (entry: LogEntry) => void;
  // Writes what is buffered and the metrics' deltas now.
  readonly flush: () => void;
}

const nowNs = () => String(BigInt(Date.now()) * 1_000_000n);

const BUFFERED = 256;

const severityOf = (level: LogLevel.LogLevel): Severity => {
  if (level === "Fatal") return "Fatal";
  if (level === "Error") return "Error";
  if (level === "Warn") return "Warn";
  if (level === "Debug") return "Debug";
  if (level === "Trace" || level === "All") return "Trace";
  return "Info";
};

const textOf = (message: unknown): string => {
  const parts = Array.isArray(message) ? message : [message];
  return parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ");
};

// A failure's own fields ({"_tag":"ConfigMissing","path":…}): what a tagged error without a
// message says.
const detailOf = (cause: Cause.Cause<unknown>): ReadonlyArray<readonly [string, unknown]> => {
  const found = Cause.findErrorOption(cause);
  if (Option.isNone(found) || typeof found.value !== "object" || found.value === null) return [];
  return [["error.detail", JSON.stringify(found.value)]];
};

// A log record; a cause's errors go in as OpenTelemetry's exception attributes, all of them with
// their stacks (Cause.pretty), so the first line is never all there is.
export const logRecord = (entry: LogEntry, at: string): LogRecord => {
  const failure =
    entry.cause === undefined || entry.cause.reasons.length === 0
      ? []
      : [
          ...attributesOf(detailOf(entry.cause)),
          ...exceptionEvents(entry.cause, at)
            .slice(0, 1)
            .flatMap((event) =>
              event.attributes.filter((one) => one.key !== "exception.stacktrace"),
            ),
          { key: "exception.stacktrace", value: { stringValue: Cause.pretty(entry.cause) } },
        ];
  return {
    timeUnixNano: at,
    severityNumber: SEVERITY[entry.severity],
    severityText: entry.severity.toUpperCase(),
    body: { stringValue: entry.message },
    attributes: [...attributesOf(Object.entries(entry.attributes ?? {})), ...failure],
    ...(entry.traceId === undefined ? {} : { traceId: entry.traceId }),
    ...(entry.spanId === undefined ? {} : { spanId: entry.spanId }),
  };
};

const noDiagnostics: Diagnostics = {
  enabled: false,
  tracer: Tracer.nativeTracer,
  logger: Logger.make(constVoid),
  write: constVoid,
  flush: constVoid,
};

// This process's diagnostics, for what records a log entry from inside Effect (`record`); none
// until the entry point provides them (cli/diagnostics.ts).
export const CurrentDiagnostics = Context.Reference<Diagnostics>("mac-cleanup/Diagnostics", {
  defaultValue: () => noDiagnostics,
});

// Writes a log entry to the diagnostics files only (never to stderr, which callers read), in the
// current span.
export const record = (entry: LogEntry) =>
  Effect.gen(function* () {
    const diagnostics = yield* CurrentDiagnostics;
    const span = yield* Effect.option(Effect.currentSpan);
    diagnostics.write(
      Option.isSome(span)
        ? { ...entry, traceId: span.value.traceId, spanId: span.value.spanId }
        : entry,
    );
  });

export const diagnosticsOff = (env: Readonly<Record<string, string | undefined>>) =>
  env["OCLEAN_DIAGNOSTICS"] === "0";

// Starts the diagnostics of this process: prunes what is past the retention, then buffers what
// comes and writes it every `flushEveryMs`, when much is buffered, and when the process exits.
export const startDiagnostics = (options: DiagnosticsOptions): Diagnostics => {
  if (diagnosticsOff(process.env)) return noDiagnostics;
  const { dir } = options;
  try {
    prune(dir, Date.now(), options.retention ?? RETENTION);
  } catch {
    // A file that cannot be removed now is removed by a later start.
  }
  const resource: Resource = {
    attributes: attributesOf([
      ["service.name", options.service],
      ["service.version", ownVersion],
      ["process.pid", process.pid],
    ]),
  };
  const deltas = makeDeltas(nowNs());
  let spans: Array<OtlpSpan> = [];
  let logs: Array<LogRecord> = [];
  const flush = () => {
    const at = Date.now();
    const lines = {
      traces: spans.length === 0 ? [] : [JSON.stringify(tracesRequest(resource, spans))],
      logs: logs.length === 0 ? [] : [JSON.stringify(logsRequest(resource, logs))],
    };
    spans = [];
    logs = [];
    try {
      const metrics = deltas(nowNs());
      appendLines(fileFor(dir, "traces", at), lines.traces);
      appendLines(fileFor(dir, "logs", at), lines.logs);
      if (metrics.length > 0) {
        appendLines(fileFor(dir, "metrics", at), [
          JSON.stringify(metricsRequest(resource, metrics)),
        ]);
      }
    } catch {
      // Diagnostics never stop the program: what cannot be written is dropped.
    }
  };
  const pushed = () => {
    if (spans.length + logs.length >= BUFFERED) flush();
  };
  const write = (entry: LogEntry) => {
    logs.push(logRecord(entry, nowNs()));
    pushed();
  };
  class FileSpan extends Tracer.NativeSpan {
    override end(endTime: bigint, exit: Parameters<Tracer.Span["end"]>[1]) {
      super.end(endTime, exit);
      const span = otlpSpan(this);
      if (span === null || !this.sampled) return;
      spans.push(span);
      pushed();
    }
  }
  const tracer = Tracer.make({ span: (span) => new FileSpan(span) });
  const logger = Logger.make<unknown, void>(({ message, logLevel, cause, fiber }) => {
    const parent = Context.getOption(fiber.context, Tracer.ParentSpan);
    const span = Option.getOrUndefined(parent);
    write({
      severity: severityOf(logLevel),
      message: textOf(message),
      attributes: fiber.getRef(References.CurrentLogAnnotations),
      cause,
      ...(span === undefined ? {} : { traceId: span.traceId, spanId: span.spanId }),
    });
  });
  setInterval(flush, options.flushEveryMs ?? 2000).unref();
  process.once("exit", flush);
  return { enabled: true, tracer, logger, write, flush };
};
