// One entry per driver, so a driver's facts are written once; tests/driver-manifest.test.ts holds
// the registry to it. Importing it loads no driver code.
import type { CategorySwitch } from "../../domain/configFile.ts";
import type { Medium } from "../../domain/medium.ts";
import type { KeepHook } from "../../domain/keepTarget.ts";
import type { StepCategory } from "../../domain/step.ts";
import { DriverId } from "../ids.ts";
import {
  allStops,
  appStops,
  dockerStops,
  downloadStops,
  repoStops,
  type StopRules,
  unusedStops,
} from "../stopRules.ts";
import { appKeep } from "./appFootprint/keep.ts";
import { appsSection } from "./appFootprint/section.ts";
import { type AppProfile, appProfiles } from "./appFootprint/profiles.ts";
import { archiveKeep } from "./archives/keep.ts";
import { cloudSection } from "./cloud/section.ts";
import { dockerSection } from "./docker/section.ts";
import { downloadsSection } from "./downloads/section.ts";
import { repoKeep } from "./repos/keep.ts";
import { reposSection } from "./repos/section.ts";
import { xcodeSection } from "./xcode/section.ts";

// config.json's driver sections, by their key in the file, in the order the file lists them: where
// a driver works, what it keeps or deletes, its thresholds. A driver reads only the section its
// entry names (tests/driver-manifest.test.ts holds it to that); what every driver shares
// (`ownership`, `sources`) is global (domain/configFile.ts).
export const sections = {
  repos: reposSection,
  apps: appsSection,
  docker: dockerSection,
  xcode: xcodeSection,
  cloud: cloudSection,
  downloads: downloadsSection,
} as const;

export type SectionKey = keyof typeof sections;

// Where a driver's owners show in the UI: the step categories but Archives
// (the archives driver's steps; its owners show under Repos) and the four no
// driver uses (Worktrees, Caches, Simulators, Artifacts). A view only:
// ownership is by owner.
export type Category = Exclude<
  StepCategory,
  "Worktrees" | "Caches" | "Simulators" | "Artifacts" | "Archives"
>;

export interface DriverEntry {
  readonly label: string;
  readonly category: Category;
  // Where the bytes it works on live (domain/medium.ts): it plans and acts only there, and no walk
  // goes into a medium no active driver names. None names Network, VmShare, Virtual, System or
  // Unknown: a file server's, a VM's, made-up and the system's files are never scanned.
  readonly media: ReadonlyArray<Medium>;
  // The category its stored steps show in, where it is not `category`.
  readonly stepCategory?: StepCategory;
  // A measurement shows its category only when it found something there;
  // every other driver's category shows, found or not.
  readonly shownWhenFound?: true;
  // config.json `sources.<id>` turns its actions on or
  // off; false for the residual, which only reports.
  readonly ownSwitch: boolean;
  // Without its own key, its actions follow this category switch (null:
  // planned whenever proposed), or the kind's own where one differs.
  readonly categorySwitch: CategorySwitch | null;
  readonly kindSwitches?: Readonly<Record<string, CategorySwitch | null>>;
  // Off until its own key turns it on: what it removes is the owner's own files.
  readonly offUntilOn?: true;
  // It claims before every other driver, so nobody else claims inside what
  // it seals; the others claim in the manifest's order.
  readonly claimsFirst?: true;
  readonly stops: StopRules;
  readonly keep?: KeepHook;
  // The config.json section it reads (`sections` above); without one it reads none.
  readonly section?: SectionKey;
  // How each app is prepared for its steps (appFootprint/profiles.ts): whether it must close, how,
  // and what closing it does. An app without one has the default profile.
  readonly appProfiles?: ReadonlyArray<AppProfile>;
  // Its kinds that take the owner's own things (a repository, an app, a download): they go to the
  // Trash whatever comes back of them; any other kind's Trash is a deletion when what it removes
  // comes back by itself (engine/disposal.ts).
  readonly ownersData?: ReadonlyArray<string>;
}

// In the order the config lists the drivers' switches.
const manifest = {
  docker: {
    label: "Containers",
    media: ["Local"],
    category: "Docker",
    ownSwitch: true,
    categorySwitch: "docker",
    stops: dockerStops,
    section: "docker",
  },
  xcode: {
    label: "Xcode",
    media: ["Local"],
    category: "DevTools",
    ownSwitch: true,
    categorySwitch: "devtools",
    kindSwitches: { DeleteSimulator: "simulators" },
    stops: unusedStops,
    section: "xcode",
  },
  homebrew: {
    label: "Homebrew",
    media: ["Local"],
    category: "Homebrew",
    ownSwitch: true,
    categorySwitch: "caches",
    stops: allStops,
  },
  appleData: {
    label: "macOS data",
    media: ["Local"],
    category: "AppleData",
    ownSwitch: true,
    categorySwitch: "caches",
    stops: allStops,
  },
  repos: {
    label: "Repositories",
    media: ["Local"],
    category: "Repos",
    ownSwitch: true,
    categorySwitch: null,
    stops: repoStops,
    keep: repoKeep,
    section: "repos",
    ownersData: ["TrashRepo", "TrashOriginal", "TrashIgnored"],
  },
  archives: {
    label: "Repository archives",
    media: ["Local"],
    category: "Repos",
    stepCategory: "Archives",
    ownSwitch: true,
    categorySwitch: null,
    stops: allStops,
    keep: archiveKeep,
    section: "repos",
    ownersData: ["DeleteArchive"],
  },
  packageManagers: {
    label: "Package managers",
    media: ["Local"],
    category: "Packages",
    ownSwitch: true,
    categorySwitch: "packages",
    stops: allStops,
  },
  runtimes: {
    label: "Runtimes",
    media: ["Local"],
    category: "Runtimes",
    ownSwitch: true,
    categorySwitch: "runtimes",
    stops: allStops,
  },
  models: {
    label: "AI models",
    media: ["Local"],
    category: "Models",
    ownSwitch: true,
    categorySwitch: "models",
    stops: allStops,
  },
  devToolData: {
    label: "Developer tools' data",
    media: ["Local"],
    category: "DevToolData",
    ownSwitch: true,
    categorySwitch: "caches",
    stops: allStops,
  },
  appFootprint: {
    label: "Apps",
    media: ["Local"],
    category: "Apps",
    ownSwitch: true,
    // An app's caches and leftovers are caches; uninstalling an unused app is
    // planned as apps always were.
    categorySwitch: "caches",
    kindSwitches: { Uninstall: null },
    stops: appStops,
    keep: appKeep,
    section: "apps",
    appProfiles,
    ownersData: ["Uninstall", "RemoveLeftovers", "ResetApp", "RemoveOldVersions"],
  },
  cloud: {
    label: "Cloud folders",
    media: ["FileProvider", "Local"],
    category: "Cloud",
    ownSwitch: true,
    categorySwitch: null,
    claimsFirst: true,
    stops: allStops,
    section: "cloud",
  },
  downloads: {
    label: "Downloads",
    media: ["Local"],
    category: "Downloads",
    shownWhenFound: true,
    ownSwitch: true,
    categorySwitch: null,
    offUntilOn: true,
    stops: downloadStops,
    section: "downloads",
    ownersData: ["TrashUsedInstaller", "TrashIdleDownload"],
  },
  // What nobody claimed: last, so it holds only what is left.
  residual: {
    label: "Unclaimed",
    media: ["Local"],
    category: "Unknown",
    ownSwitch: false,
    categorySwitch: null,
    stops: allStops,
  },
} as const satisfies Readonly<Record<string, DriverEntry>>;

type Manifest = typeof manifest;
export type ManifestId = keyof Manifest;

const isManifestId = (driver: string): driver is ManifestId => Object.hasOwn(manifest, driver);

const ids: ReadonlyArray<ManifestId> = Object.keys(manifest).filter((id) => isManifestId(id));

export const driverEntry = (driver: string): DriverEntry | undefined =>
  isManifestId(driver) ? manifest[driver] : undefined;

const has = (flag: "claimsFirst" | "shownWhenFound") => (id: ManifestId) => flag in manifest[id];

// Every driver, in the order they claim: the one that claims first, then
// the others in the manifest's order (the residual last).
export const claimOrder: ReadonlyArray<ManifestId> = [
  ...ids.filter(has("claimsFirst")),
  ...ids.filter((id) => !has("claimsFirst")(id)),
];

// What a driver says of itself, from its entry.
export const identityOf = (id: ManifestId) => ({
  id: DriverId.make(id),
  label: manifest[id].label,
  category: manifest[id].category,
});

// The drivers with a switch of their own (config.json `sources.<driver>`).
export type SwitchedDriver = {
  readonly [K in ManifestId]: Manifest[K]["ownSwitch"] extends true ? K : never;
}[ManifestId];

export const switchedDrivers = ids.filter((id): id is SwitchedDriver => manifest[id].ownSwitch);

// The categories of the drivers whose category every measurement shows,
// found or not (categories.ts engineCategories).
export const alwaysShownCategories: ReadonlyArray<Category> = ids
  .filter((id) => !has("shownWhenFound")(id))
  .map((id) => manifest[id].category);

// The media a driver works on; none for a driver the manifest does not know.
export const mediaOf = (driver: string): ReadonlyArray<Medium> => driverEntry(driver)?.media ?? [];

// The media these drivers work on: the only ones a walk goes into.
export const walkedMedia = (drivers: ReadonlyArray<string>): ReadonlySet<Medium> =>
  new Set(drivers.flatMap((driver) => mediaOf(driver)));

// A driver the manifest does not know takes the generic rule.
export const stopRulesOf = (driver: string): StopRules => driverEntry(driver)?.stops ?? allStops;

// The kinds of a driver that take the owner's own things (DriverEntry.ownersData).
export const ownersDataOf = (driver: string): ReadonlyArray<string> =>
  driverEntry(driver)?.ownersData ?? [];

export const keepHookOf = (driver: string): KeepHook | undefined => driverEntry(driver)?.keep;

// The config.json section a driver reads; null for none.
export const sectionOf = (driver: string): SectionKey | null =>
  driverEntry(driver)?.section ?? null;
