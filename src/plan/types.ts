// A driver whose tool is missing plans nothing and says why; only a failing store stops the command.
import type { MeasureEntry, ProjectFacts } from "../domain/measure.ts";
import type { MeasureItem } from "../domain/measureItem.ts";
import type { MeasuredConflict, MeasuredOwner, SkippedDriver } from "../domain/measureOwner.ts";
import type { AbsolutePath, EpochSeconds } from "../domain/primitives.ts";
import type { RunScope } from "../domain/records.ts";
import type { PlannedStep } from "../domain/step.ts";

// What was looked at and left alone, with why.
export interface Skipped {
  readonly path: AbsolutePath;
  readonly reason: string;
}

export interface PlanContext {
  readonly scope: RunScope;
  readonly now: EpochSeconds;
}

export interface Planned {
  readonly steps: ReadonlyArray<PlannedStep>;
  // What was looked at and left alone, with why.
  readonly skipped: ReadonlyArray<Skipped>;
}

export interface Measured {
  // Each byte in one entry only.
  readonly entries: ReadonlyArray<MeasureEntry>;
  readonly projects: ReadonlyArray<ProjectFacts>;
  readonly items: ReadonlyArray<MeasureItem>;
  // The engine's survey: owners (whose sums and items the measurement
  // derives), the residual's biggest folders, contested paths and skipped
  // drivers.
  readonly survey?: SurveyMeasured;
}

export interface SurveyMeasured {
  readonly owners: ReadonlyArray<MeasuredOwner>;
  // What a driver measured inside an owner's claims, in words, by the owner's
  // item key ("images 20.0 GB · build cache 2.0 GB").
  readonly breakdowns: ReadonlyMap<string, string>;
  readonly candidates: ReadonlyArray<MeasureItem>;
  readonly conflicts: ReadonlyArray<MeasuredConflict>;
  readonly skippedDrivers: ReadonlyArray<SkippedDriver>;
}

export const nothingMeasured: Measured = { entries: [], projects: [], items: [] };

// A category that could not be measured: its entry says why; no items.
export const measuredOnly = (entry: MeasureEntry): Measured => ({
  entries: [entry],
  projects: [],
  items: [],
});
