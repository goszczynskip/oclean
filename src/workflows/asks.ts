// An answer is recorded at once, without waiting for the process acting on the run (a
// compare-and-set on each step's state; that process never touches a step that waits for the
// owner), and is acted on in its next pass. With nothing acting on the run, the answer acts itself
// once the lock is free, unless the run is paused.
import { Effect, Match, Option } from "effect";
import { type AppClosed, type Ask, type AskOption, parseAskId } from "../domain/ask.ts";
import { traitsOf } from "../domain/machine.ts";
import { type RunId, stepNoOf, StepRef } from "../domain/primitives.ts";
import type { Step } from "../domain/step.ts";
import { Refused } from "../errors.ts";
import { nowSeconds } from "../system/clock.ts";
import { recover } from "../run/drive.ts";
import { Store } from "../store/Store.ts";
import { Lock } from "../system/Lock.ts";
import { actOnDecided } from "./act.ts";
import { appsOfAsk, asksOf } from "./askDerive.ts";
import { prepareResolved, resolveBlocker } from "./blockers.ts";
import { approvalFor } from "./decisionCheck.ts";
import { requireOpen, type RunView, viewRun } from "./views.ts";
import { Schema } from "effect";

export interface Answer {
  // Null before a run: the preflight's ask.
  readonly run: RunId | null;
  readonly ask: string;
  readonly option: string;
}

export interface Answered {
  // What the answer did, in words.
  readonly message: string;
  readonly run: RunView | null;
  // How each app asked to close went; absent when no app was.
  readonly apps?: ReadonlyArray<AppClosed> | undefined;
}

const refuse = (message: string) => Effect.fail(new Refused({ message }));

const isStepRef = Schema.is(StepRef);

const stepsOf = (ask: Ask, steps: ReadonlyArray<Step>) =>
  steps.filter((step) => ask.steps.some((ref) => isStepRef(ref) && stepNoOf(ref) === step.no));

// Decided for the Trash with what was asked: confirmed, changes may go.
const confirm = (step: Step) =>
  Effect.gen(function* () {
    const traits = traitsOf(step.spec);
    const consent = {
      confirmed: traits.destructive,
      discardChanges: traits.losesChanges,
    };
    const approval = approvalFor(step.spec, "Trash", consent, yield* nowSeconds);
    return yield* (yield* Store).move(step, { _tag: "approve", approval });
  });

// It leaves the run: put off to a later one, or aborted.
const leave = (step: Step, reason: "Postponed" | "Aborted") =>
  Effect.gen(function* () {
    const at = yield* nowSeconds;
    const store = yield* Store;
    if (step.state._tag === "Held" && reason === "Postponed") {
      return yield* store.move(step, {
        _tag: "invalidate",
        at,
        reason: `skipped: ${step.state.reason}`,
      });
    }
    return yield* store.move(step, { _tag: "withdraw", at, reason });
  });

const each = <A, E, R>(steps: ReadonlyArray<Step>, act: (step: Step) => Effect.Effect<A, E, R>) =>
  Effect.forEach(steps, act, { discard: true });

const retried = (steps: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    const store = yield* Store;
    yield* each(steps, (step) => store.move(step, { _tag: "retry" }));
  });

// The apps closed as their profiles say: the steps of each that closed go again; the others wait.
const appsResolved = (apps: ReadonlyArray<string>, steps: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    const outcome = yield* prepareResolved(apps);
    const closed = new Set(outcome.closed.map((bundleId) => `app:${bundleId}`));
    yield* retried(
      steps.filter((step) => step.state._tag === "Held" && closed.has(step.state.blocker.id)),
    );
    return { message: outcome.message, apps: outcome.apps };
  });

const resolved = (ask: Ask, steps: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    const apps = appsOfAsk(ask.id);
    if (apps !== null) return yield* appsResolved(apps, steps);
    const id = parseAskId(ask.id);
    if (id?._tag !== "Blocker") return yield* refuse(`${ask.id} is not a blocker`);
    const outcome = yield* resolveBlocker(id.blocker);
    if (outcome.resolved) yield* retried(steps);
    return { message: outcome.message, apps: outcome.apps };
  });

const chosen = (ask: Ask, picked: AskOption, steps: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    const one = steps.filter((step) => `s${step.no}` === picked.id);
    yield* each(one, confirm);
    yield* each(
      steps.filter((step) => !one.includes(step)),
      (step) => leave(step, "Postponed"),
    );
    return ask.kind === "Choice" ? `${picked.label}: chosen` : "confirmed";
  });

interface Did {
  readonly message: string;
  readonly apps?: ReadonlyArray<AppClosed> | undefined;
}

const said = (message: string): Did => ({ message });

// What the option does to the ask's steps; what it did, in words (and to each app it closed).
const carryOut = (ask: Ask, picked: AskOption, steps: ReadonlyArray<Step>) =>
  Match.value(picked.effect).pipe(
    Match.when("Resolve", () => resolved(ask, steps)),
    Match.when("Retry", () => retried(steps).pipe(Effect.as(said("trying again")))),
    Match.when("Skip", () =>
      each(steps, (step) => leave(step, "Postponed")).pipe(Effect.as(said("skipped"))),
    ),
    Match.when("Cancel", () =>
      each(steps, (step) => leave(step, "Aborted")).pipe(Effect.as(said("cancelled"))),
    ),
    Match.when("Confirm", () =>
      ask.kind === "Choice"
        ? chosen(ask, picked, steps).pipe(Effect.map(said))
        : each(steps, confirm).pipe(Effect.as(said("confirmed"))),
    ),
    Match.exhaustive,
  );

// Acts on what is decided once no other process does, unless paused.
const actNow = (runId: RunId) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* (yield* Lock).acquireWaiting;
      yield* recover;
      const store = yield* Store;
      const run = yield* store.run(runId);
      const steps = yield* store.steps(runId);
      const decided = steps.some((step) => step.state._tag === "Approved");
      if (Option.isNone(run) || run.value.paused || !decided) return yield* viewRun(runId);
      return yield* actOnDecided(runId);
    }),
  );

const answerRun = (runId: RunId, answer: Answer) =>
  Effect.gen(function* () {
    yield* requireOpen(runId);
    const store = yield* Store;
    const run = yield* store.run(runId);
    if (Option.isNone(run)) return yield* refuse(`there is no run r${runId}`);
    const steps = yield* store.steps(runId);
    const ask = asksOf(run.value, steps).find((one) => one.id === answer.ask);
    if (ask === undefined) return yield* refuse(`${answer.ask} was answered already`);
    const picked = ask.options.find((one) => one.id === answer.option);
    if (picked === undefined) return yield* refuse(`${answer.ask} has no option ${answer.option}`);
    const did = yield* carryOut(ask, picked, stepsOf(ask, steps));
    return { ...did, run: yield* actNow(runId) } satisfies Answered;
  });

// Before a run: resolving a blocker is all an answer can do.
const answerBefore = (answer: Answer) =>
  Effect.gen(function* () {
    const id = parseAskId(answer.ask);
    if (id?._tag !== "Blocker" || answer.option !== "resolve") {
      return yield* refuse("before a run, only a blocker can be resolved");
    }
    const apps = appsOfAsk(answer.ask);
    const outcome =
      apps === null ? yield* resolveBlocker(id.blocker) : yield* prepareResolved(apps);
    return { message: outcome.message, apps: outcome.apps, run: null } satisfies Answered;
  });

export const answerAsk = (answer: Answer) =>
  Effect.gen(function* () {
    const answered: Answered =
      answer.run === null ? yield* answerBefore(answer) : yield* answerRun(answer.run, answer);
    return answered;
  });

// No step of the run starts until it is resumed; the running ones finish.
export const pauseRun = (runId: RunId) =>
  Effect.gen(function* () {
    yield* requireOpen(runId);
    yield* (yield* Store).setPaused(runId, true);
    return yield* viewRun(runId);
  });
