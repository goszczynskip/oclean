import { Effect, Option } from "effect";
import { type ConfigChange, configDiff } from "../domain/configDiff.ts";
import {
  isSupersededReason,
  runStatus,
  type RunStatus,
  type StepView,
} from "../domain/runStatus.ts";
import { resolveConfig } from "../domain/config.ts";
import { progressOf, type RunProgress } from "../domain/runProgress.ts";
import type { Ask } from "../domain/ask.ts";
import { asksOf } from "./askDerive.ts";
import {
  type AbsolutePath,
  type ConfigRevisionId,
  type RunId,
  stepNoOf,
  StepRef,
} from "../domain/primitives.ts";
import { Schema } from "effect";
import type { RunRecord, RunScope } from "../domain/records.ts";
import type { Step } from "../domain/step.ts";
import { Lock } from "../system/Lock.ts";
import { Place } from "../system/Place.ts";
import { Store } from "../store/Store.ts";
import { Refused } from "../errors.ts";
import { type RunTrash, runTrash } from "./emptyTrash.ts";

export interface RunView {
  readonly run: RunRecord;
  readonly status: RunStatus;
  readonly steps: ReadonlyArray<Step>;
  // The config the run was planned on, the one in force now, and what changed
  // between them. Steps check the config in force when they run.
  readonly configRevisionId: ConfigRevisionId | null;
  readonly latestConfigRevisionId: ConfigRevisionId | null;
  readonly configDiff: ReadonlyArray<ConfigChange>;
  // The scan roots of the config the run was planned on (none without one),
  // for clients that group its steps by where they are.
  readonly scanRoots: ReadonlyArray<AbsolutePath>;
  // What it freed so far and how many steps are where, by driver; whether a
  // process acts on it now, it is paused, its decided steps wait to resume.
  readonly progress: RunProgress;
  // What it asks the owner now (domain/ask.ts).
  readonly asks: ReadonlyArray<Ask>;
  // What its steps put in the Trash and is there still: the owner may empty those (emptyTrash.ts).
  readonly inTrash: RunTrash;
}

const isStepRef = Schema.is(StepRef);

// What waits for the owner: undecided, decided and not acted on, or held by
// what is in its way.
export const awaitingConsent = (steps: ReadonlyArray<Step>) =>
  steps.filter(
    (step) =>
      step.state._tag === "Proposed" ||
      step.state._tag === "Approved" ||
      step.state._tag === "Held",
  );

// The run's config against the newest revision.
const configView = (run: RunRecord) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const latest = yield* store.latestConfigRevision;
    const planned =
      run.configRevisionId === null ? null : yield* store.configRevision(run.configRevisionId);
    const { home } = yield* Place;
    return {
      scanRoots: planned === null ? [] : resolveConfig(planned.file, home).repos.roots,
      configRevisionId: run.configRevisionId,
      latestConfigRevisionId: latest?.id ?? null,
      configDiff: planned === null || latest === null ? [] : configDiff(planned.file, latest.file),
    };
  });

// What a step says about its run's status.
const statusOf = (step: Step): StepView => {
  const state = step.state;
  if (state._tag === "Withdrawn") return { state: state._tag, withdrawnAs: state.reason };
  if (state._tag === "Invalidated") {
    return { state: state._tag, superseded: isSupersededReason(state.reason) };
  }
  return { state: state._tag };
};

export const viewRun = (id: RunId) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const found = yield* store.run(id);
    if (Option.isNone(found)) return yield* new Refused({ message: `there is no run r${id}` });
    const steps = yield* store.steps(id);
    // Superseded only by a newer run of the same scope.
    const latest = yield* store.newestRunIdOf(found.value.scope);
    const context = {
      isLatest: Option.contains(latest, id),
      lockHeld: yield* (yield* Lock).isHeld,
    };
    const status = runStatus(
      steps.map((step) => statusOf(step)),
      context,
    );
    const config = yield* configView(found.value);
    const asks = asksOf(found.value, steps);
    const asked = new Set(
      asks.flatMap((ask) => ask.steps.filter((ref) => isStepRef(ref)).map((ref) => stepNoOf(ref))),
    );
    const progress = progressOf(steps, { ...context, paused: found.value.paused, asked });
    const inTrash = yield* runTrash(id);
    return {
      run: found.value,
      status,
      steps,
      ...config,
      progress,
      asks,
      inTrash,
    } satisfies RunView;
  });

// The newest run of all, whatever its scope.
export const latestRun = Effect.gen(function* () {
  const latest = yield* (yield* Store).latestRunId;
  return Option.isNone(latest) ? null : yield* viewRun(latest.value);
});

// The newest run of a scope: the only run of that scope that can still be
// continued.
export const latestRunOf = (scope: RunScope) =>
  Effect.gen(function* () {
    const latest = yield* (yield* Store).newestRunIdOf(scope);
    return Option.isNone(latest) ? null : yield* viewRun(latest.value);
  });

// A run can be continued while no newer run of its scope replaced it.
export const requireOpen = (id: RunId) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const run = yield* store.run(id);
    if (Option.isNone(run)) return yield* new Refused({ message: `there is no run r${id}` });
    const newest = yield* store.newestRunIdOf(run.value.scope);
    if (Option.isSome(newest) && newest.value !== id) {
      return yield* new Refused({
        message: `r${id} was superseded by r${newest.value}; see cleanup scan`,
      });
    }
    return id;
  });
