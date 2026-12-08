import type { StepCategory } from "../domain/step.ts";
import { alwaysShownCategories, driverEntry } from "./drivers/manifest.ts";

// The category a stored step of the driver shows in.
export const stepCategoryOfDriver = (driver: string): StepCategory => {
  const entry = driverEntry(driver);
  return entry?.stepCategory ?? entry?.category ?? "Unknown";
};

// The categories the engine's drivers measure into, and what is left of the
// volume (System): what every measurement shows, found or not. The older
// categories (Worktrees, Artifacts, Simulators, Archives, Caches) and those
// the manifest shows only when found (Downloads) show only in measurements
// that have them.
export const engineCategories: ReadonlySet<string> = new Set<StepCategory>([
  ...alwaysShownCategories,
  "System",
]);

export const driverLabelOf = (driver: string): string => driverEntry(driver)?.label ?? driver;
