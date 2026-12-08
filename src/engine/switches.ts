// Measuring always surveys every driver; an action whose switch is off is potential, never a step.
// An action of a driver with no category switch is planned whenever its driver proposes it.
import type { Sources } from "../domain/configFile.ts";
import type { CategorySwitch } from "../domain/configFile.ts";
import { type DriverSwitch, isDriverSwitch } from "../domain/driverSwitches.ts";
import { driverEntry } from "./drivers/manifest.ts";

// The category switch an action needs; null when none does.
const switchOf = (driver: string, kind: string): CategorySwitch | null => {
  const entry = driverEntry(driver);
  if (entry === undefined) return null;
  const byKind = entry.kindSwitches?.[kind];
  return byKind === undefined ? entry.categorySwitch : byKind;
};

// A driver's own key (config.json `sources.<driver>`) wins over the category
// switch its kinds have; a driver off until it is on stays off without it.
export const switchedOn = (sources: Sources, driver: string, kind: string): boolean => {
  const own = isDriverSwitch(driver) ? sources.drivers[driver] : undefined;
  if (own !== undefined) return own;
  if (driverEntry(driver)?.offUntilOn === true) return false;
  const needed = switchOf(driver, kind);
  return needed === null || sources[needed];
};

// Whether a driver's actions are planned, as far as its own switch or its
// category's tells (a kind with a switch of its own aside).
export const driverOn = (sources: Sources, driver: DriverSwitch): boolean =>
  switchedOn(sources, driver, "");
