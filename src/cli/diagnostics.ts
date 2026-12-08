// Every command runs inside one span, `cleanup <command>`, with its arguments, written to the
// state folder's logs/ with what it logs and its metrics (system/telemetry). Started by the plugin,
// the span is the child of the plugin's (TRACEPARENT). A failure is logged with its whole cause:
// every error, its stack, and the errors it was caused by.
import { Cause, Effect, Exit, Tracer } from "effect";
import { CliError } from "effect/cli";
import { earlyPlace } from "../system/Place.ts";
import { CurrentDiagnostics, record, startDiagnostics } from "../system/telemetry/diagnostics.ts";
import { METRICS, timed } from "../system/telemetry/metrics.ts";
import { commandOf, recordedArgs } from "../system/telemetry/command.ts";
import { parentFrom } from "../system/telemetry/trace.ts";

// `--help` is a request, not a failure (main.ts).
const asked = (cause: Cause.Cause<unknown>) => {
  const found = Cause.findErrorOption(cause);
  return (
    found._tag === "Some" &&
    CliError.isCliError(found.value) &&
    found.value._tag === "ShowHelp" &&
    found.value.errors.length === 0
  );
};

// A mistake in the command line is the caller's; anything else failed here.
const severityOf = (cause: Cause.Cause<unknown>) => {
  const found = Cause.findErrorOption(cause);
  return found._tag === "Some" && CliError.isCliError(found.value) ? "Warn" : "Error";
};

export const withDiagnostics = <A, E, R>(
  program: Effect.Effect<A, E, R>,
  args: ReadonlyArray<string>,
): Effect.Effect<A, E, R> => {
  const diagnostics = startDiagnostics({ dir: earlyPlace().logs, service: "mac-cleanup-cli" });
  const command = commandOf(args);
  const name = command === "" ? "cleanup" : `cleanup ${command}`;
  const parent = parentFrom(process.env);
  const logFailure = (exit: Exit.Exit<A, E>) =>
    Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause) || asked(exit.cause)
      ? Effect.void
      : record({
          severity: severityOf(exit.cause),
          message: `${name} failed`,
          attributes: { command, args: recordedArgs(args) },
          cause: exit.cause,
        });
  return program.pipe(
    Effect.onExit(logFailure),
    Effect.withSpan(name, {
      kind: "server",
      attributes: { command, args: recordedArgs(args) },
      ...(parent === null ? {} : { parent: Tracer.externalSpan(parent) }),
    }),
    timed(METRICS.command, (outcome) => ({ command, outcome })),
    Effect.withTracer(diagnostics.tracer),
    Effect.provideService(CurrentDiagnostics, diagnostics),
    Effect.withLogger(diagnostics.logger),
  );
};
