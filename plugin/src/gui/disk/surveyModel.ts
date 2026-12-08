import type { Config, MeasureView } from "../../rpc.ts";
import { human } from "../words.ts";

type Conflict = NonNullable<MeasureView["conflicts"]>[number];
type Skipped = NonNullable<MeasureView["skippedDrivers"]>[number];

// What the panel calls each driver; a driver it does not know by its id.
export const DRIVER_LABELS: Readonly<Record<string, string>> = {
  cloud: "Cloud folders",
  docker: "Docker",
  colima: "Colima",
  orbstack: "OrbStack",
  podman: "Podman",
  xcode: "Xcode",
  homebrew: "Homebrew",
  appleData: "Apple data",
  repos: "Repositories",
  packageManagers: "Package managers",
  runtimes: "Runtimes",
  models: "AI models",
  devToolData: "Developer tool data",
  appFootprint: "Apps",
  archives: "Archives",
  residual: "Unclaimed",
};

export const driverLabel = (driver: string) => DRIVER_LABELS[driver] ?? driver;

export interface CandidateRow {
  readonly driver: string;
  readonly label: string;
  // "Clear caches · Low · 1.2 GB — why", one per action it would propose.
  readonly actions: ReadonlyArray<string>;
}

export interface DecisionRow {
  readonly path: string;
  readonly size: string | null;
  readonly candidates: ReadonlyArray<CandidateRow>;
}

const actionWords = (action: Conflict["candidates"][number]["actions"][number]) =>
  [action.kind, action.risk, action.frees === null ? null : human(action.frees)]
    .filter((part) => part !== null)
    .join(" · ") + (action.why === "" ? "" : ` — ${action.why}`);

// The paths that wait for the owner's decision; none from an older CLI. One
// the owner chose already (in config.json) waits no more.
export const decisionsOf = (view: MeasureView): ReadonlyArray<DecisionRow> =>
  (view.conflicts ?? [])
    .filter((conflict) => conflict.decided === null)
    .map((conflict) => ({
      path: conflict.path,
      size: conflict.bytes === null ? null : human(conflict.bytes),
      candidates: conflict.candidates.map((candidate) => ({
        driver: candidate.driver,
        label: `${driverLabel(candidate.driver)}: ${candidate.label}`,
        actions: candidate.actions.map(actionWords),
      })),
    }));

export const UNTIL_DECIDED = "Until you decide, it is counted as Unclaimed.";

// config.json with the owner's choice for a path: the driver that handles it.
// Other paths' choices and every other key stay as they were.
export const withOwnership = (config: Config, path: string, driver: string): Config => ({
  ...config,
  ownership: { ...config.ownership, [path]: driver },
});

export interface SkippedRow {
  readonly driver: string;
  readonly text: string;
  readonly installed: boolean;
}

const skippedRow = (skipped: Skipped): SkippedRow => ({
  driver: skipped.driver,
  text: `${skipped.label}: ${skipped.reason}`,
  installed: skipped.installed,
});

export interface SkippedLines {
  readonly shown: ReadonlyArray<SkippedRow>;
  // Drivers whose tool is not installed: behind "Show all".
  readonly notInstalled: number;
}

// "Docker: daemon not running": the drivers that are installed but measured
// nothing; with `all`, the ones not installed too. Then the places no walk went into or that could
// not be read ("/Users/me/OrbStack is a VM share (OrbStack, nfs): no driver works there"), always.
export const skippedLines = (view: MeasureView, all: boolean): SkippedLines => {
  const rows = (view.skippedDrivers ?? []).map((skipped) => skippedRow(skipped));
  const places = (view.skippedPlaces ?? []).map((place): SkippedRow => ({
    driver: "",
    text: `${place.path} ${place.reason}`,
    installed: true,
  }));
  return {
    shown: [...rows.filter((row) => all || row.installed), ...places],
    notInstalled: rows.filter((row) => !row.installed).length,
  };
};
