// What a step freed is the allocated blocks of its targets before and after, unless its driver or
// tool reported it: a cloud eviction measures each file; Docker reports what it reclaimed inside its
// VM disk, which does not shrink.
import { Duration, Effect } from "effect";
import { nowSeconds } from "../system/clock.ts";
import { record } from "../system/telemetry/diagnostics.ts";
import { count, METRICS, observe } from "../system/telemetry/metrics.ts";
import { tagTrace } from "../system/telemetry/trace.ts";
import { Host } from "../engine/host.ts";
import { Store } from "../store/Store.ts";
import { type StepEvent, UNDER_WAY } from "../domain/machine.ts";
import { type AbsolutePath, type EpochSeconds, runRef } from "../domain/primitives.ts";
import { measured, noOutcome, type Step, type StepOutcome } from "../domain/step.ts";
import type { DriverStepSpec } from "../engine/stepBridge.ts";
import { execute, type Stop, verify } from "./step.ts";
import type { LeftOut } from "../engine/guard.ts";

const messageOf = (error: { readonly _tag: string; readonly message?: string }) =>
  error.message ?? error._tag;

// What a step acts on: its driver's targets.
const allocatedAt = (targets: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    return yield* (yield* Host).allocated(targets);
  });

// The outcome with what it freed: as the driver said, else as measured.
export const withFreed = (
  said: StepOutcome,
  before: number | null,
  after: number | null,
): StepOutcome => {
  if (said.freed !== null || before === null || after === null) return said;
  return { ...said, freed: measured(before - after) };
};

// What a step that went without some of its paths says of them (run/step.ts narrowed).
export const withLeftOut = (said: StepOutcome, leftOut: ReadonlyArray<LeftOut>): StepOutcome => {
  if (leftOut.length === 0) return said;
  const reasons = [...new Set(leftOut.map((one) => one.reason))].join("; ");
  const left = `${leftOut.length} left out: ${reasons}`;
  return { ...said, note: said.note === null ? left : `${said.note}; ${left}` };
};

const acted = (
  executing: Step,
  spec: DriverStepSpec,
  before: number | null,
  leftOut: ReadonlyArray<LeftOut>,
) =>
  Effect.gen(function* () {
    const discardChanges =
      executing.state._tag === "Executing" && executing.state.approval?.discardChanges === true;
    return yield* execute(executing, spec, discardChanges).pipe(
      Effect.flatMap((said) =>
        allocatedAt(spec.targets).pipe(
          Effect.map((after) => (at: EpochSeconds): StepEvent => ({
            _tag: "succeed",
            at,
            outcome: withLeftOut(withFreed(said ?? noOutcome, before, after), leftOut),
          })),
        ),
      ),
      Effect.tapCause((cause) =>
        record({
          severity: "Warn",
          message: `step ${runRef(executing.runId)}#${executing.no} failed`,
          attributes: { driver: spec.driver, kind: spec.kind, targets: spec.targets },
          cause,
        }),
      ),
      Effect.catch((error) =>
        Effect.succeed((at: EpochSeconds): StepEvent => ({
          _tag: "fail",
          at,
          error: messageOf(error),
        })),
      ),
    );
  });

// A step the owner decided for the Trash, with something in its way they can
// deal with, waits for them (Held: the run asks); any other is skipped.
const stopping = (step: Step, stop: Stop) =>
  Effect.map(nowSeconds, (at): StepEvent => {
    const decided = "approval" in step.state && step.state.approval?.decision === "Trash";
    return stop.blocker !== null && decided
      ? { _tag: "hold", reason: stop.reason, blocker: stop.blocker }
      : { _tag: "invalidate", at, reason: stop.reason };
  });

// A step's span (`step r12#3`, its verify and act inside), and its metrics: how long it took and
// how it ended, by driver and kind, and what it freed.
const observed =
  (step: Step) =>
  <E, R>(running: Effect.Effect<Step, E, R>) =>
    Effect.gen(function* () {
      const ref = runRef(step.runId);
      yield* tagTrace("oclean.run", ref);
      const [took, ended] = yield* Effect.timed(running);
      const { driver, kind } = step.spec;
      const outcome = { driver, kind, outcome: ended.state._tag };
      yield* Effect.annotateCurrentSpan("outcome", ended.state._tag);
      yield* observe(METRICS.step, Duration.toMillis(took), outcome);
      yield* count(METRICS.stepOutcome, outcome);
      const freed = ended.state._tag === "Done" ? (ended.state.outcome.freed?.bytes ?? 0) : 0;
      if (freed > 0) yield* count(METRICS.freed, { driver }, freed);
      return ended;
    }).pipe(
      Effect.withSpan(`step ${runRef(step.runId)}#${step.no}`, {
        attributes: {
          "oclean.run": runRef(step.runId),
          step: step.no,
          driver: step.spec.driver,
          kind: step.spec.kind,
          owner: step.spec.owner.key,
          targets: step.spec.targets.length,
        },
      }),
    );

// Runs a Pending or Approved step. Returns the step in its final state:
// done, failed, skipped, or held for the owner.
export const runStep = (step: Step) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const verifying = yield* store.move(step, { _tag: "verify" });
    const verdict = yield* verify(verifying, yield* nowSeconds).pipe(Effect.withSpan("verify"));
    if (verdict._tag === "Stop") {
      yield* Effect.annotateCurrentSpan("stopped", verdict.stop.reason);
      return yield* store.move(verifying, yield* stopping(verifying, verdict.stop));
    }
    const before = yield* allocatedAt(verdict.spec.targets);
    const executing = yield* store.move(verifying, { _tag: "start", at: yield* nowSeconds });
    const event = yield* acted(executing, verdict.spec, before, verdict.leftOut).pipe(
      Effect.withSpan("act"),
    );
    return yield* store.move(executing, event(yield* nowSeconds));
  }).pipe(observed(step));

// What a step a dead process left behind becomes: one that was running
// failed, as far as anyone knows; one being verified waits again when the
// owner decided it (resuming acts on it), else it never started.
const recovered = (step: Step, now: EpochSeconds): StepEvent => {
  if (step.state._tag === "Executing") {
    return { _tag: "fail", at: now, error: "interrupted while running" };
  }
  if (step.state._tag === "Verifying" && step.state.approval?.decision === "Trash") {
    return { _tag: "requeue" };
  }
  return { _tag: "invalidate", at: now, reason: "interrupted before it started" };
};

// Under the lock nobody else is running, so a step still under way (Pending,
// Verifying or Executing) belongs to a process that died.
export const recover = Effect.gen(function* () {
  const store = yield* Store;
  const now = yield* nowSeconds;
  const stranded = yield* store.stepsIn(UNDER_WAY);
  yield* Effect.forEach(stranded, (step) => store.move(step, recovered(step, now)), {
    discard: true,
  });
  return stranded.length;
});
