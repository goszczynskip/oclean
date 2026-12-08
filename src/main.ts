// Its exit codes are part of the CLI's contract (src/contract/commandLine.ts ExitCode).
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Exit, type Runtime } from "effect";
import { CliError, Command } from "effect/cli";
import { app } from "./cli/commands.ts";
import { withDiagnostics } from "./cli/diagnostics.ts";
import { ExitCode } from "./contract/commandLine.ts";
import { ownVersion } from "./ownFiles.ts";

interface Failure {
  readonly _tag?: unknown;
  readonly message?: unknown;
  readonly path?: unknown;
  readonly lockFile?: unknown;
  readonly operation?: unknown;
}

const messageOf = (failure: Failure): string => {
  if (failure._tag === "LockHeld")
    return `another cleanup is running (${String(failure.lockFile)})`;
  if (failure._tag === "ConfigError") return `${String(failure.path)}: ${String(failure.message)}`;
  if (failure._tag === "ConfigMissing") {
    return `${String(failure.path)}: cannot read it; create it from config.example.json (or with \`config --set\`, or the Disk panel)`;
  }
  if (failure._tag === "StoreError") {
    return `the database refused to ${String(failure.operation)}: ${String(failure.message)}`;
  }
  return typeof failure.message === "string" && failure.message !== ""
    ? failure.message
    : String(failure._tag);
};

// The exit code for a failure; prints the reason when the CLI has not.
const report = (error: unknown): Effect.Effect<number> => {
  if (CliError.isCliError(error)) {
    // `--help` is a request, not a mistake; help shown for a parse error is.
    const asked = error._tag === "ShowHelp" && error.errors.length === 0;
    return Effect.succeed(asked ? ExitCode.Done : ExitCode.Usage);
  }
  const failure = error as Failure;
  const code = failure._tag === "ConfigMissing" ? ExitCode.NoConfig : ExitCode.Failed;
  return Console.error(`cleanup: ${messageOf(failure)}`).pipe(Effect.as(code));
};

// Each command runs in its own span, logged under the state folder (cli/diagnostics.ts).
const program = withDiagnostics(
  Command.run(app, { version: ownVersion }),
  process.argv.slice(2),
).pipe(
  Effect.matchEffect({
    onSuccess: () => Effect.succeed(ExitCode.Done),
    onFailure: (error) => report(error),
  }),
  // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the program's entry point.
  Effect.provide(NodeServices.layer),
);

// The program's result is its exit code; a defect exits with 1.
const teardown: Runtime.Teardown = (exit, onExit) => {
  onExit(Exit.isSuccess(exit) && typeof exit.value === "number" ? exit.value : 1);
};

NodeRuntime.runMain(program, { teardown });
