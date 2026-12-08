import { Cause, Clock, Effect, Exit } from "effect";
import {
  type MeasureEntry,
  measureEntry,
  unavailableEntry,
  type Volume,
} from "../domain/measure.ts";
import { measureItem } from "../domain/measureItem.ts";
import { ownerBytes } from "../domain/measureOwner.ts";
import type { PhaseId, PhaseStatus, PlannedPhase } from "../domain/measurePhase.ts";
import type { StepCategory } from "../domain/step.ts";
import { measurePhase } from "../plan/measure.ts";
import { measuredOnly, nothingMeasured, type Measured, type PlanContext } from "../plan/types.ts";
import type { StepError, StepServices } from "../run/step.ts";
import { DiskUsage, type SystemVolume } from "../strategy/DiskUsage.ts";
import { Progress } from "../system/Progress.ts";
import { record } from "../system/telemetry/diagnostics.ts";
import { METRICS, observe } from "../system/telemetry/metrics.ts";
import { human } from "../text/bytes.ts";

// In the order a client shows them: the volume, then the engine's survey
// (every driver, one walk of the folders looked at).
export const PHASES: ReadonlyArray<PhaseId> = ["volume", "survey"];

// In the order they start: the longest first.
export const START_ORDER: ReadonlyArray<PhaseId> = ["survey", "volume"];

// How many phases run at once.
export const PHASE_CONCURRENCY = 2;

export const PHASE_LABELS: Record<PhaseId, string> = {
  volume: "Disk",
  survey: "Owners",
};

// Every phase; none needs a tool of its own (each driver says why it is skipped).
export const planPhases = Effect.succeed(
  PHASES.map((id): PlannedPhase => ({ id, label: PHASE_LABELS[id], tool: null, skipped: null })),
);

export interface PhaseResult {
  readonly measured: Measured;
  readonly volume: Volume | null;
}

// The categories the volume phase measures besides the volume: no source has them.
export const VOLUME_CATEGORIES: ReadonlyArray<StepCategory> = ["System"];

// The startup disk's other volumes, one System item each: never freed.
export const systemMeasured = (volumes: ReadonlyArray<SystemVolume>): Measured => ({
  ...nothingMeasured,
  entries: [
    measureEntry({
      category: "System",
      project: null,
      bytes: volumes.reduce((total, volume) => total + volume.bytes, 0),
      reclaimableBytes: 0,
      note: "macOS, its own volumes and what lies outside the folders looked at; nothing here is freed",
    }),
  ],
  items: volumes.map((volume) =>
    measureItem({
      category: "System",
      key: `${volume.role}:${volume.name}`,
      label: volume.name,
      bytes: volume.bytes,
      detail: `${volume.role} volume · never reclaimable`,
    }),
  ),
});

const systemNow = DiskUsage.use((usage) => usage.systemVolumes).pipe(
  Effect.map(systemMeasured),
  Effect.catchTag("DiskUsageError", (error) =>
    Effect.succeed(measuredOnly(unavailableEntry("System", `${error.tool}: ${error.message}`))),
  ),
);

const volumeNow = Effect.all(
  [DiskUsage.use((usage) => usage.volume).pipe(Effect.orElseSucceed(() => null)), systemNow],
  { concurrency: 2 },
).pipe(Effect.map(([volume, measured]): PhaseResult => ({ measured, volume })));

const work = (
  id: PhaseId,
  context: PlanContext,
): Effect.Effect<PhaseResult, StepError, StepServices | DiskUsage> =>
  id === "volume"
    ? volumeNow
    : Effect.map(measurePhase(id, context), (measured): PhaseResult => ({
        measured,
        volume: null,
      }));

const sumBytes = (entries: ReadonlyArray<MeasureEntry>) =>
  entries.reduce((total, entry) => total + entry.bytes, 0);

const notesOf = (entries: ReadonlyArray<MeasureEntry>) =>
  [...new Set(entries.flatMap((entry) => (entry.note === null ? [] : [entry.note])))].join("; ");

// How a phase that ran ended, and the few words a client shows for it.
const ending = (result: PhaseResult): { status: PhaseStatus; summary: string | null } => {
  if (result.volume !== null)
    return { status: "Done", summary: `${human(result.volume.availableBytes)} available` };
  const entries = result.measured.entries;
  if (entries.length > 0 && entries.every((entry) => entry.status === "Unavailable")) {
    return { status: "Failed", summary: notesOf(entries) };
  }
  const survey = result.measured.survey;
  if (survey !== undefined) {
    const bytes = survey.owners.reduce((total, owner) => total + ownerBytes(owner), 0);
    return { status: "Done", summary: `${human(bytes)} · ${survey.owners.length} owners` };
  }
  return { status: "Done", summary: human(sumBytes(entries)) };
};

const failureText = <E>(cause: Cause.Cause<E>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

const endingOf = <E>(skipped: string | null, exit: Exit.Exit<PhaseResult, E>) => {
  if (skipped !== null) return { status: "Skipped" as const, summary: skipped };
  return Exit.isSuccess(exit)
    ? ending(exit.value)
    : { status: "Failed" as const, summary: failureText(exit.cause) };
};

// Runs a phase between its Started and its Finished (a skipped one has only
// its Finished); its outcome, failed or not, and how long it took.
export const runPhase = (planned: PlannedPhase, context: PlanContext) =>
  Effect.gen(function* () {
    const progress = yield* Progress;
    const startedAt = yield* Clock.currentTimeMillis;
    if (planned.skipped === null) {
      yield* progress.emit({ _tag: "Started", id: planned.id, at: startedAt });
    }
    const exit = yield* Effect.exit(
      work(planned.id, context).pipe(Effect.withSpan(`measure ${planned.id}`)),
    );
    const finishedAt = yield* Clock.currentTimeMillis;
    const durationMs = Math.max(0, finishedAt - startedAt);
    const { status, summary } = endingOf(planned.skipped, exit);
    yield* observe(METRICS.phase, durationMs, { phase: planned.id, status });
    if (Exit.isFailure(exit)) {
      yield* record({
        severity: "Warn",
        message: `measure ${planned.id} failed`,
        cause: exit.cause,
      });
    }
    yield* progress.emit({
      _tag: "Finished",
      id: planned.id,
      at: finishedAt,
      durationMs,
      status,
      summary,
    });
    return { exit, timing: { id: planned.id, durationMs, status } };
  });
