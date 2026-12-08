// Opening the run (`apply --from-measure … --hold`) takes a moment; then the decide job (the same one
// the `decide` RPC starts) acts on it.
// Laws: tests/oracles/fromMeasure.oracle.test.ts (F1–F3)
import { Effect } from "effect";
import { RunJson } from "../../../src/contract/run.ts";
import { type CliFailed, decodeCli } from "../cli.ts";
import type { CleanStarted, JobView, Selection } from "../rpc.ts";
import { runViewOf } from "../views.ts";

export interface DecideInput {
  readonly run: string;
  readonly decisions: ReadonlyArray<{ readonly step: string; readonly decision: null }>;
  readonly discardChanges: boolean;
  readonly hold: boolean;
}

export interface CleanPorts {
  // Runs the CLI with --json and returns what it printed, parsed.
  readonly cli: (args: ReadonlyArray<string>) => Effect.Effect<unknown, CliFailed>;
  // Starts the decide job (the same one the `decide` RPC starts).
  readonly decide: (input: DecideInput) => Effect.Effect<JobView>;
}

export interface FromMeasureInput {
  // The measurement the owner looked at.
  readonly snapshot: number;
  // What was chosen: actions by id, owners' or nodes' stops.
  readonly select: Selection;
  // Of the actions it stands for, the ones the owner confirmed remove
  // something for good; true: every one that does.
  readonly confirmDestructive: ReadonlyArray<string> | boolean;
  // The owner agreed to lose the uncommitted changes of chosen worktrees.
  readonly discardChanges?: boolean;
}

// The whole choice as one --selection: action ids and stops alike.
export const selectionArgs = (select: Selection) => ["--selection", JSON.stringify(select)];

const confirmArgs = (confirm: FromMeasureInput["confirmDestructive"]) => {
  if (confirm === true) return ["--confirm-all-destructive"];
  if (confirm === false) return [];
  return confirm.flatMap((id) => ["--confirm-destructive", id]);
};

export const fromMeasureArgs = (input: FromMeasureInput) => [
  "apply",
  "--from-measure",
  String(input.snapshot),
  ...selectionArgs(input.select),
  ...confirmArgs(input.confirmDestructive),
  ...(input.discardChanges === true ? ["--discard-changes"] : []),
  "--hold",
];

export const cleanFromMeasure = (ports: CleanPorts, input: FromMeasureInput) =>
  Effect.gen(function* () {
    const printed = yield* ports.cli(fromMeasureArgs(input));
    const run = runViewOf(yield* decodeCli(RunJson)(printed));
    // Every step is decided already: the job acts on them.
    const job = yield* ports.decide({
      run: run.ref,
      decisions: [],
      discardChanges: false,
      hold: false,
    });
    return { run, selected: run.steps.map((step) => step.ref), job } satisfies CleanStarted;
  });
