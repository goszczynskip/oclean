// One layout whatever goes on. Measuring's phases: the volume (System), the engine's survey, one per
// driver (`survey:<driver>`), or, in older measurements, one per source.
import type { MeasureJobState, StepCategory } from "../../rpc.ts";
import { SLICE_ORDER, type SliceKey } from "../diskModel.ts";
import { human } from "../words.ts";
import { type Phased, phasedSteps, type ProgressRun, isEnded, freedBy } from "./progressModel.ts";

export type Activity =
  // The stored measurement is still being read.
  | { readonly _tag: "Unknown" }
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Measuring" }
  | { readonly _tag: "Measured" }
  | { readonly _tag: "Queued"; readonly total: number }
  | {
      readonly _tag: "Cleaning";
      readonly done: number;
      readonly total: number;
      readonly freed: number;
      readonly paused: boolean;
    }
  | {
      readonly _tag: "Cleaned";
      readonly done: number;
      readonly total: number;
      readonly freed: number;
      readonly failed: number;
    };

// The category each driver measures into (the CLI's src/engine/categories.ts).
export const DRIVER_CATEGORIES: Readonly<Record<string, SliceKey>> = {
  cloud: "Cloud",
  docker: "Docker",
  xcode: "DevTools",
  homebrew: "Homebrew",
  appleData: "AppleData",
  repos: "Repos",
  archives: "Archives",
  packageManagers: "Packages",
  runtimes: "Runtimes",
  models: "Models",
  devToolData: "DevToolData",
  appFootprint: "Apps",
  downloads: "Downloads",
  residual: "Unknown",
};

// Older measurements' phases, one per source.
const SOURCE_PHASES: Readonly<Record<string, ReadonlyArray<SliceKey>>> = {
  repos: ["Repos", "Worktrees", "Artifacts"],
  apps: ["Apps"],
  docker: ["Docker"],
  simulators: ["Simulators"],
  caches: ["Caches"],
  devtools: ["DevTools"],
  packages: ["Packages"],
  runtimes: ["Runtimes"],
  models: ["Models"],
  archives: ["Archives"],
};

const SURVEYED = SLICE_ORDER.filter((key) => key !== "System");

const SURVEY_PREFIXES = ["survey:", "survey/"];

// The categories a phase measures.
export const phaseCategories = (id: string): ReadonlyArray<SliceKey> => {
  if (id === "volume") return ["System"];
  if (id === "survey") return SURVEYED;
  const prefix = SURVEY_PREFIXES.find((one) => id.startsWith(one));
  if (prefix !== undefined) {
    const category = DRIVER_CATEGORIES[id.slice(prefix.length)];
    return category === undefined ? [] : [category];
  }
  return SOURCE_PHASES[id] ?? [];
};

// The categories being measured now: those whose phase has not ended; all
// of them until the CLI lists its phases.
export const measuringKeys = (job: MeasureJobState): ReadonlySet<SliceKey> => {
  if (job._tag !== "Running") return new Set();
  if (job.phases.length === 0) return new Set(SLICE_ORDER);
  const going = job.phases.filter(
    (phase) => phase.state._tag === "Pending" || phase.state._tag === "Running",
  );
  return new Set(going.flatMap((phase) => phaseCategories(phase.id)));
};

const ACTING = new Set(["Verifying", "Removing"]);

const categoryActivity = (steps: ReadonlyArray<Phased>, paused: boolean): Activity => {
  const ended = steps.filter((entry) => isEnded(entry.phase));
  const done = steps.filter((entry) => entry.phase === "Done");
  const freed = done.reduce((sum, entry) => sum + freedBy(entry.step), 0);
  const counts = { done: done.length, total: steps.length, freed };
  if (ended.length === steps.length) {
    const failed = steps.filter((entry) => entry.phase === "Failed").length;
    return { _tag: "Cleaned", ...counts, failed };
  }
  const acting = steps.some((entry) => ACTING.has(entry.phase));
  if (!acting && ended.length === 0) return { _tag: "Queued", total: steps.length };
  return { _tag: "Cleaning", ...counts, paused };
};

// The cleaning's activity by category, for the categories it touches.
export const cleanActivities = (
  run: ProgressRun,
  selected: ReadonlySet<string>,
): ReadonlyMap<StepCategory, Activity> => {
  const byCategory = new Map<StepCategory, Array<Phased>>();
  for (const entry of phasedSteps(run, selected)) {
    const steps = byCategory.get(entry.step.category) ?? [];
    steps.push(entry);
    byCategory.set(entry.step.category, steps);
  }
  const paused = run.paused;
  return new Map(
    [...byCategory].map(([category, steps]) => [category, categoryActivity(steps, paused)]),
  );
};

export interface ActivityInput {
  readonly measured: boolean;
  // The stored measurement was read: before, nothing is said of a row.
  readonly known: boolean;
  readonly measuring: ReadonlySet<SliceKey>;
  readonly cleaning: ReadonlyMap<StepCategory, Activity>;
}

export const activityOf = (key: SliceKey, input: ActivityInput): Activity => {
  const cleaning = input.cleaning.get(key);
  if (cleaning !== undefined) return cleaning;
  if (input.measuring.has(key)) return { _tag: "Measuring" };
  if (input.measured) return { _tag: "Measured" };
  return input.known ? { _tag: "Idle" } : { _tag: "Unknown" };
};

// The dot pulses while its category is measured or cleaned.
export const animates = (activity: Activity) =>
  activity._tag === "Measuring" || (activity._tag === "Cleaning" && !activity.paused);

// The dot's tooltip.
export const activityTip = (activity: Activity): string | null => {
  if (activity._tag === "Measuring") return "Measuring…";
  if (activity._tag === "Cleaning") return activity.paused ? "Paused" : "Cleaning…";
  if (activity._tag === "Queued") return "Waiting to be cleaned";
  if (activity._tag === "Idle") return "Not measured yet";
  return null;
};

// What the row says of a cleaning in place of what it would free.
export const activityText = (activity: Activity): string | null => {
  if (activity._tag === "Queued") return "waiting";
  if (activity._tag === "Cleaning") {
    const freed = activity.freed > 0 ? ` · freed ${human(activity.freed)}` : "";
    return `${activity.done} of ${activity.total}${freed}`;
  }
  if (activity._tag !== "Cleaned") return null;
  const failed = activity.failed > 0 ? `, ${activity.failed} failed` : "";
  return activity.done > 0 ? `freed ${human(activity.freed)}${failed}` : `nothing removed${failed}`;
};
