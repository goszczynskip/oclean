import { Effect } from "effect";
import { wordOf } from "../../../src/contract/commandLine.ts";
import { EmptiedJson, ReportJson, RunJson } from "../../../src/contract/run.ts";
import { type CliOptions, failed, runCli } from "../cli.ts";
import type { Decision } from "../rpc.ts";
import { runViewOf } from "../views.ts";

// The run named, else the newest; null before the first run.
export const latestOrNamed = (options: CliOptions, run: string | null) =>
  runCli(options, ["report", ...(run === null ? [] : ["--run", run])], ReportJson).pipe(
    Effect.map((printed) => (printed === null ? null : runViewOf(printed))),
  );

// Deletes for good what the run put in the Trash and is there still, nothing else of it; the run
// as it is then.
export const emptyRunTrash = (options: CliOptions, run: string) =>
  runCli(options, ["empty-trash", "--run", run, "--confirm"], EmptiedJson).pipe(
    Effect.andThen(latestOrNamed(options, run)),
    Effect.flatMap((view) => (view === null ? failed(`run ${run} is gone`) : Effect.succeed(view))),
  );

const decisionArgs = (entry: { readonly step: string; readonly decision: Decision | null }) =>
  entry.decision === null
    ? ["--revoke", entry.step]
    : ["--decide", `${entry.step}=${wordOf(entry.decision)}`];

// What to record on a run and whether to act on it: a step named in
// `confirmDestructive` is one the owner confirmed losing for good, decided for
// the Trash in the same call.
export interface DecideRequest {
  readonly run: string;
  readonly decisions: ReadonlyArray<{
    readonly step: string;
    readonly decision: Decision | null;
  }>;
  readonly discardChanges: boolean;
  readonly hold: boolean;
  readonly confirmDestructive?: ReadonlyArray<string>;
}

// The CLI's command line for a request.
export const applyArgs = (input: DecideRequest): ReadonlyArray<string> => [
  "apply",
  "--continue",
  input.run,
  ...input.decisions.flatMap((entry) => decisionArgs(entry)),
  ...(input.discardChanges ? ["--discard-changes"] : []),
  ...(input.confirmDestructive ?? []).flatMap((ref) => ["--confirm-destructive", ref]),
  ...(input.hold ? ["--hold"] : []),
];

export const decide = (options: CliOptions, input: DecideRequest) =>
  runCli(options, applyArgs(input), RunJson, input.hold ? "Quick" : "Acting").pipe(
    Effect.map(runViewOf),
  );
