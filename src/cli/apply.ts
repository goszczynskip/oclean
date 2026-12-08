import { Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { Refused } from "../errors.ts";
import {
  MeasureSnapshotId,
  RunRef,
  runIdOf,
  SessionId,
  StepNo,
  StepRef,
  stepNoOf,
} from "../domain/primitives.ts";
import { applyNew, type Report } from "../workflows/apply.ts";
import { abortRun, continueRun, type Decisions } from "../workflows/consent.ts";
import { applyFromMeasure } from "../workflows/fromMeasure.ts";
import { pauseRun } from "../workflows/asks.ts";
import { decisionOf, DecisionWord } from "../contract/commandLine.ts";
import { runJson } from "./json.ts";
import { renderRun } from "./render.ts";
import { live } from "./layers.ts";
import { runAndPrint, scopeFlags, scopeOf, selectionFlag } from "./shared.ts";

// `--decide s5=keep-30`: a step and what the owner decided for it, in the
// contract's words.
const DecideArg = Schema.String.pipe(
  Schema.decodeTo(Schema.TemplateLiteralParser(["s", Schema.FiniteFromString, "=", DecisionWord])),
);

// `--from-measure 12`: a measurement by its id.
const SnapshotArg = Schema.FiniteFromString.pipe(Schema.decodeTo(MeasureSnapshotId));

const applyFlags = {
  ...scopeFlags,
  session: Flag.optional(Flag.String("session").pipe(Flag.withSchema(SessionId))).pipe(
    Flag.withDescription("Report in this OpenCode session"),
  ),
  newSession: Flag.Boolean("new-session").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Report in a new OpenCode session of the run's own"),
  ),
  continueRun: Flag.optional(Flag.String("continue").pipe(Flag.withSchema(RunRef))).pipe(
    Flag.withDescription("Record decisions on the open run (r12), then act on the decided steps"),
  ),
  approve: Flag.String("approve").pipe(
    Flag.withSchema(StepRef),
    Flag.atLeast(0),
    Flag.withDescription("With --continue: decide a step (s5) for the Trash, as --decide s5=trash"),
  ),
  decide: Flag.String("decide").pipe(
    Flag.withSchema(DecideArg),
    Flag.atLeast(0),
    Flag.withDescription(
      "With --continue: s5=trash, s5=keep-30, s5=keep-90, s5=keep-forever or s5=later",
    ),
  ),
  revoke: Flag.String("revoke").pipe(
    Flag.withSchema(StepRef),
    Flag.atLeast(0),
    Flag.withDescription("With --continue: take back the decision on a step not acted on yet"),
  ),
  pause: Flag.optional(Flag.String("pause").pipe(Flag.withSchema(RunRef))).pipe(
    Flag.withDescription(
      "Pause the run: no step starts until it is continued (the running ones finish)",
    ),
  ),
  hold: Flag.Boolean("hold").pipe(
    Flag.withDefault(false),
    Flag.withDescription("With --continue: record the decisions, act on none yet"),
  ),
  discardChanges: Flag.Boolean("discard-changes").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "A worktree removal decided for the Trash may lose the worktree's uncommitted changes",
    ),
  ),
  confirmDestructive: Flag.String("confirm-destructive").pipe(
    Flag.atLeast(0),
    Flag.withDescription(
      "Confirm that a step decided for the Trash (s5 with --continue, an action with --from-measure) removes something for good",
    ),
  ),
  fromMeasure: Flag.optional(Flag.String("from-measure").pipe(Flag.withSchema(SnapshotArg))).pipe(
    Flag.withDescription(
      "A new run of the actions chosen (--select) in this measurement, without surveying again",
    ),
  ),
  select: Flag.String("select").pipe(
    Flag.atLeast(0),
    Flag.withDescription("With --from-measure: an action of the measurement to clean, by id"),
  ),
  selection: selectionFlag,
  confirmAllDestructive: Flag.Boolean("confirm-all-destructive").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "With --from-measure: confirm every chosen action that removes something for good",
    ),
  ),
  abort: Flag.optional(Flag.String("abort").pipe(Flag.withSchema(RunRef))).pipe(
    Flag.withDescription("Withdraw what the open run (r12) waits for"),
  ),
};

type Parsed<T> =
  T extends Flag.Flag<infer F> ? F : T extends Argument.Argument<infer G> ? G : never;
type ApplyInput = { readonly [K in keyof typeof applyFlags]: Parsed<(typeof applyFlags)[K]> };

const reportOf = (input: ApplyInput): Effect.Effect<Report, Refused> => {
  if (Option.isSome(input.session)) {
    return input.newSession
      ? Effect.fail(new Refused({ message: "use --session or --new-session, not both" }))
      : Effect.succeed({ _tag: "Session", session: input.session.value });
  }
  return Effect.succeed(input.newSession ? { _tag: "NewSession" } : { _tag: "Quiet" });
};

const decodeStepRefs = Schema.decodeUnknownEffect(Schema.Array(StepRef));

// --approve is --decide <step>=trash.
const decisionsOf = (
  input: ApplyInput,
  confirmed: ReadonlyArray<typeof StepRef.Type>,
): Decisions => ({
  decide: [
    ...input.approve.map((ref) => ({ no: stepNoOf(ref), decision: "Trash" as const })),
    ...input.decide.map(([, no, , word]) => ({
      no: StepNo.make(no),
      decision: decisionOf(word),
    })),
  ],
  undecide: input.revoke.map((ref) => stepNoOf(ref)),
  discardChanges: input.discardChanges,
  confirmDestructive: confirmed.map((ref) => stepNoOf(ref)),
  hold: input.hold,
});

const continueWith = (input: ApplyInput, run: typeof RunRef.Type) =>
  decodeStepRefs(input.confirmDestructive).pipe(
    Effect.mapError(
      () => new Refused({ message: "with --continue, --confirm-destructive names a step (s5)" }),
    ),
    Effect.flatMap((confirmed) => continueRun(runIdOf(run), decisionsOf(input, confirmed))),
  );

const fromMeasureWith = (input: ApplyInput, snapshot: MeasureSnapshotId) => {
  const decided = input.decide.length + input.approve.length + input.revoke.length > 0;
  if (continuing(input) || decided) {
    return Effect.fail(
      new Refused({ message: "--from-measure starts a new run; it takes --select, not decisions" }),
    );
  }
  if (input.confirmAllDestructive && input.confirmDestructive.length > 0) {
    return Effect.fail(
      new Refused({ message: "use --confirm-destructive or --confirm-all-destructive, not both" }),
    );
  }
  return applyFromMeasure({
    snapshot,
    select: [...input.select, ...input.selection.flat()],
    confirmDestructive: input.confirmAllDestructive ? "All" : input.confirmDestructive,
    discardChanges: input.discardChanges,
    hold: input.hold,
  });
};

const decides = (input: ApplyInput) =>
  input.approve.length + input.decide.length + input.revoke.length > 0 ||
  input.confirmDestructive.length > 0 ||
  input.discardChanges ||
  input.hold;

const continuing = (input: ApplyInput) =>
  Option.isSome(input.continueRun) || Option.isSome(input.abort) || Option.isSome(input.pause);

const applyProgram = (input: ApplyInput) => {
  if (Option.isSome(input.fromMeasure)) return fromMeasureWith(input, input.fromMeasure.value);
  if (input.select.length + input.selection.length > 0 || input.confirmAllDestructive) {
    return Effect.fail(
      new Refused({
        message:
          "--select, --selection and --confirm-all-destructive need --from-measure <snapshot>",
      }),
    );
  }
  if (Option.isSome(input.continueRun)) return continueWith(input, input.continueRun.value);
  if (Option.isSome(input.abort)) return abortRun(runIdOf(input.abort.value));
  if (Option.isSome(input.pause)) return pauseRun(runIdOf(input.pause.value));
  if (decides(input)) {
    return Effect.fail(
      new Refused({
        message: "--approve, --decide, --revoke and --hold need --continue <run>",
      }),
    );
  }
  return Effect.all([scopeOf(input), reportOf(input)]).pipe(
    Effect.flatMap(([scope, report]) => applyNew(scope, report)),
  );
};

export const applyCommand = Command.make("apply", applyFlags, (input) =>
  runAndPrint(applyProgram(input), { text: renderRun, json: runJson }, live({ changes: "apply" })),
).pipe(
  Command.withDescription(
    "Run the steps that need no consent and record the ones that do; with --continue, run the approved ones",
  ),
);
