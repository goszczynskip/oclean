// Spans across processes and what a trace is about. The plugin starts each CLI call in a span of
// its own and hands it to the CLI as W3C trace context in TRACEPARENT (the variable OpenTelemetry's
// environment propagation names), so the CLI's command span is that span's child: one trace from
// the click to the step. A trace is tagged with the run or measurement it worked on
// (`oclean.run`, `oclean.measure`), which `cleanup debug --run r12` looks for.
import { Effect, Option, type Tracer } from "effect";

export const TRACEPARENT = "TRACEPARENT";

const FORMAT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/u;

export const traceparentOf = (span: { readonly traceId: string; readonly spanId: string }) =>
  `00-${span.traceId}-${span.spanId}-01`;

// The span this process was started in, when TRACEPARENT names one.
export const parentFrom = (
  env: Readonly<Record<string, string | undefined>>,
): { readonly traceId: string; readonly spanId: string } | null => {
  const match = FORMAT.exec(env[TRACEPARENT] ?? "");
  return match === null ? null : { traceId: match[1] ?? "", spanId: match[2] ?? "" };
};

export type Tag = "oclean.run" | "oclean.measure";

// The span and the outermost span of this process above it.
const tagged = (current: Tracer.Span, tag: Tag, value: string) => {
  let span = current;
  span.attribute(tag, value);
  for (;;) {
    const parent = Option.getOrUndefined(span.parent);
    if (parent?._tag !== "Span") break;
    span = parent;
  }
  span.attribute(tag, value);
};

// Tags the current span and the outermost one of this process (its command), so the trace is
// found by what it worked on.
export const tagTrace = (tag: Tag, value: string): Effect.Effect<void> =>
  Effect.flatMap(Effect.option(Effect.currentSpan), (current) =>
    Effect.sync(() => {
      if (Option.isSome(current)) tagged(current.value, tag, value);
    }),
  );
