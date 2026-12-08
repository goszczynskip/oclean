// The server part's diagnostics, in the same local files as the CLI's (src/system/telemetry): each
// CLI call in a span of its own (`cli measure`, kind client) whose id the CLI is given in
// TRACEPARENT, so the call and the command it ran are one trace; how long each call took; the
// failures of calls and jobs; and what the window reports (`reportError`). Nothing is sent
// anywhere. Installed once by the plugin (server.ts); until then, and in tests, nothing is written.
import { Cause, Effect } from "effect";
import {
  CurrentDiagnostics,
  type Diagnostics,
  type LogEntry,
  record,
  startDiagnostics,
} from "../../src/system/telemetry/diagnostics.ts";
import { commandOf, recordedArgs } from "../../src/system/telemetry/command.ts";
import { METRICS, timed } from "../../src/system/telemetry/metrics.ts";
import { TRACEPARENT, traceparentOf } from "../../src/system/telemetry/trace.ts";
import type { WindowError } from "./wire.ts";

let installed: Diagnostics | null = null;

// Starts writing to `logs` (the CLI's own logs folder for the plugin's place).
export const installDiagnostics = (logs: string) => {
  installed ??= startDiagnostics({ dir: logs, service: "mac-cleanup-plugin" });
  return installed;
};

export const pluginLog = (entry: LogEntry) => installed?.write(entry);

// A failure of the plugin's own (a job, the plugin starting), with its whole cause.
export const logFailure = (message: string, cause: Cause.Cause<unknown>) =>
  Effect.sync(() => {
    if (!Cause.hasInterruptsOnly(cause)) pluginLog({ severity: "Error", message, cause });
  });

export const logWindowError = (error: WindowError) =>
  pluginLog({
    severity: "Error",
    message: `window: ${error.where}: ${error.message}`,
    attributes: {
      source: "window",
      where: error.where,
      "exception.message": error.message,
      ...(error.stack === null ? {} : { "exception.stacktrace": error.stack }),
    },
  });

// Runs a CLI call in its span: `call` is given the environment variables that make the CLI's
// command span its child. A failed call is logged with what the CLI said and its exit code.
// The exit code a failed call names, when it has one (CliFailed's `code`).
const codeOf = (error: { readonly message: string }) => {
  const { code } = error as { readonly code?: unknown };
  return typeof code === "number" ? code : null;
};

export const tracedCall = <A, E extends { readonly message: string }, R>(
  args: ReadonlyArray<string>,
  call: (env: Readonly<Record<string, string>>) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => {
  const diagnostics = installed;
  if (diagnostics === null) return call({});
  const command = commandOf(args);
  const recorded = recordedArgs(args);
  return Effect.currentSpan.pipe(
    Effect.orDie,
    Effect.flatMap((span) => call({ [TRACEPARENT]: traceparentOf(span) })),
    Effect.tapError((error) =>
      Effect.andThen(
        Effect.annotateCurrentSpan({ "process.exit.code": codeOf(error) ?? -1 }),
        record({
          severity: "Warn",
          message: `cleanup ${command} failed: ${error.message}`,
          attributes: { command, args: recorded, "process.exit.code": codeOf(error) },
        }),
      ),
    ),
    Effect.withSpan(`cli ${command}`, {
      kind: "client",
      root: true,
      attributes: { command, args: recorded },
    }),
    timed(METRICS.cliCall, (outcome) => ({ command, outcome })),
    Effect.withTracer(diagnostics.tracer),
    Effect.provideService(CurrentDiagnostics, diagnostics),
  );
};
