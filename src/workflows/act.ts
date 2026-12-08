// Before each step starts, the run is read again: a step answered meanwhile (from another process)
// is acted on in a next pass, and a paused run starts no more steps. The lock is the caller's.
// Laws: tests/oracles/runs.oracle.test.ts (M5: a paused run starts no step)
import { Effect, Option } from "effect";
import { Refused } from "../errors.ts";
import { nowSeconds } from "../system/clock.ts";
import { runStep } from "../run/drive.ts";
import { LANES_AT_ONCE, lanesOf } from "../run/lanes.ts";
import { appName } from "../system/Apps.ts";
import { Messenger } from "../system/Messenger.ts";
import { Settings } from "../system/Settings.ts";
import { Store } from "../store/Store.ts";
import { DAY_SECONDS, type RunId, type StepNo } from "../domain/primitives.ts";
import type { Decision, Step } from "../domain/step.ts";
import { keepTargetOf } from "../domain/keepTarget.ts";
import { type HoldFor, keepAppLocked, keepKeyedLocked, keepRepoLocked } from "./keep.ts";
import { decidedMessage } from "./messages.ts";
import { type RunView, viewRun } from "./views.ts";

// At most this many passes over what was decided while acting.
const PASSES = 20;

// The run's session hears what the owner approved, wherever they approved it.
const tellSession = (view: RunView, approved: ReadonlyArray<StepNo>) => {
  const session = view.run.session;
  return session === null
    ? Effect.void
    : Messenger.use((messenger) =>
        messenger.toSession(session, "Cleanup decisions", decidedMessage(view, approved)),
      ).pipe(Effect.ignore);
};

const holdOf = (decision: Decision, archiveAge: number): HoldFor => {
  if (decision === "Keep30") return { _tag: "For", seconds: 30 * DAY_SECONDS };
  if (decision === "Keep90") return { _tag: "For", seconds: 90 * DAY_SECONDS };
  if (decision === "KeepForever") return { _tag: "Forever" };
  return { _tag: "For", seconds: archiveAge };
};

// Acts on one decided step: keeps it, puts it off to a later run, or trashes it.
const carryOut = (step: Step, decision: Decision) =>
  Effect.gen(function* () {
    if (decision === "Trash") return yield* runStep(step).pipe(Effect.asVoid);
    if (decision === "Later") {
      const at = yield* nowSeconds;
      return yield* (yield* Store)
        .move(step, { _tag: "withdraw", at, reason: "Postponed" })
        .pipe(Effect.asVoid);
    }
    const { config } = yield* Settings;
    const hold = holdOf(decision, config.repos.archiveAge);
    const target = keepTargetOf(step.subject, step.spec);
    if (target._tag === "App") {
      const app = { bundleId: target.bundleId, label: appName(step.subject), path: step.subject };
      return yield* keepAppLocked(app, hold, "Decision").pipe(Effect.asVoid);
    }
    if (target._tag === "Keyed") {
      return yield* keepKeyedLocked(target, hold, "Decision").pipe(Effect.asVoid);
    }
    return yield* keepRepoLocked(target.path, hold, "Decision").pipe(Effect.asVoid);
  });

// The decided steps.
const decided = (steps: ReadonlyArray<Step>) =>
  steps.flatMap((step) =>
    step.state._tag === "Approved" ? [{ step, decision: step.state.approval.decision }] : [],
  );

const isPaused = (runId: RunId) =>
  Effect.gen(function* () {
    const run = yield* (yield* Store).run(runId);
    return Option.isSome(run) && run.value.paused;
  });

// A keep withdraws every step of its repository; read the step again before
// acting on it, and leave it if it is no longer decided, or the run paused.
const actOnFresh = (runId: RunId, step: Step, decision: Decision) =>
  Effect.gen(function* () {
    if (yield* isPaused(runId)) return;
    const current = (yield* (yield* Store).steps(runId)).find((entry) => entry.no === step.no);
    if (current?.state._tag !== "Approved") return;
    yield* carryOut(current, decision);
  });

const pass = (runId: RunId, todo: ReturnType<typeof decided>) =>
  Effect.gen(function* () {
    const kept = todo.filter(({ decision }) => decision !== "Trash");
    yield* Effect.forEach(kept, ({ step, decision }) => actOnFresh(runId, step, decision), {
      discard: true,
    });
    const trashed = todo.flatMap(({ step, decision }) => (decision === "Trash" ? [step] : []));
    yield* Effect.forEach(
      lanesOf(trashed),
      (lane) => Effect.forEach(lane, (step) => actOnFresh(runId, step, "Trash"), { discard: true }),
      { concurrency: LANES_AT_ONCE, discard: true },
    );
  });

// Nothing to act on: a run started from a measurement whose other steps
// wait for answers (its asks) is simply shown; any other run waits for the
// owner's decisions.
const nothingDecided = (runId: RunId) =>
  Effect.gen(function* () {
    const run = yield* (yield* Store).run(runId);
    if (Option.isSome(run) && run.value.snapshot !== null) return yield* viewRun(runId);
    return yield* new Refused({ message: "nothing is decided yet" });
  });

// Acts on every decided step of the run, and on those decided while it acts,
// then tells its session.
export const actOnDecided = (runId: RunId) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const first = decided(yield* store.steps(runId));
    if (first.length === 0) return yield* nothingDecided(runId);
    const acted = new Set<StepNo>();
    let todo = first;
    for (let round = 0; round < PASSES && todo.length > 0; round += 1) {
      for (const { step } of todo) acted.add(step.no);
      yield* pass(runId, todo);
      if (yield* isPaused(runId)) break;
      // Decided meanwhile: an answer from another process, a held step retried.
      todo = decided(yield* store.steps(runId));
    }
    const view = yield* viewRun(runId);
    yield* tellSession(view, [...acted]);
    return view;
  });
