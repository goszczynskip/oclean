// Outlives the window; one at a time. Expected to take as long as the newest measurements took (the
// view's estimate); before any, nothing is expected. Only ever starts when the owner asks.
import { Clock, Effect } from "effect";
import type { CliFailed } from "../cli.ts";
import type { MeasureEvent } from "../../../src/domain/measurePhase.ts";
import type { MeasureJobState, MeasureView, PhaseView } from "../rpc.ts";
import { applyEvent } from "./measurePhases.ts";

export interface MeasurePorts {
  // The newest stored measurement; null before the first. Runs no tool.
  readonly latest: Effect.Effect<MeasureView | null, CliFailed>;
  // Measures now, telling each event as it comes.
  readonly measure: (
    onEvent: (event: MeasureEvent) => void,
  ) => Effect.Effect<MeasureView, CliFailed>;
}

// What the newest measurements say the next one takes; null before any.
export const expectedMs = (latest: MeasureView | null) =>
  latest === null ? null : Math.max(1, latest.expectedSeconds) * 1000;

const idle: MeasureJobState = { _tag: "Idle" };

const running = (
  startedAt: number,
  expected: number | null,
  phases: ReadonlyArray<PhaseView>,
): MeasureJobState => ({
  _tag: "Running",
  startedAt,
  expectedMs: expected,
  phases,
});

// `fork` runs the job past the request that started it: in the plugin's scope.
export const makeMeasureJob = (
  ports: MeasurePorts,
  fork: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<unknown>,
) => {
  let job: MeasureJobState = idle;
  // Read through a call: the job changes while an effect waits.
  const current = (): MeasureJobState => job;
  const phasesNow = () => (job._tag === "Idle" ? [] : job.phases);

  const onEvent = (event: MeasureEvent) => {
    if (job._tag === "Running") {
      job = running(job.startedAt, job.expectedMs, applyEvent(job.phases, event));
    }
  };

  const finish = (outcome: Effect.Effect<MeasureView, CliFailed>) =>
    outcome.pipe(
      Effect.flatMap(() => Effect.sync(() => (job = idle))),
      Effect.catch((error) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) =>
          Effect.sync(
            () => (job = { _tag: "Failed", message: error.message, at, phases: phasesNow() }),
          ),
        ),
      ),
    );

  // Starts a job unless one runs; the job either way.
  const start = Effect.gen(function* () {
    if (current()._tag === "Running") return current();
    const latest = yield* ports.latest.pipe(Effect.orElseSucceed(() => null));
    const startedAt = yield* Clock.currentTimeMillis;
    // Another start may have claimed the job while the newest one was read;
    // from here to the fork nothing yields, so no other start can.
    if (current()._tag === "Running") return current();
    job = running(startedAt, expectedMs(latest), []);
    yield* fork(finish(ports.measure(onEvent)));
    return current();
  });

  return { state: Effect.sync(current), start };
};

export type MeasureJobs = ReturnType<typeof makeMeasureJob>;
