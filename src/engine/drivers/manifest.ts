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
  // Where the bytes it works on may live (domain/medium.ts), and where it scans unless config.json
  // chooses otherwise: it plans and acts only where it scans, and no walk goes into a place no
  // active driver scans.
  readonly media: DriverMedia;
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

export interface DriverMedia {
  // What its code can safely work on: what it reads there and every effect it proposes (an effect
  // is refused where it cannot act, EFFECT_MEDIA). Nobody supports Virtual, System or Unknown.
  readonly supports: ReadonlyArray<Medium>;
  // What it scans when config.json says nothing: within `supports`.
  readonly defaults: ReadonlyArray<Medium>;
  // The section whose `media` replaces `defaults` and whose `mounts` names places it may enter
  // besides (within `supports`, domain/driverMedia.ts); without one its choice is fixed.
  readonly chosenIn?: SectionKey;
}

// This Mac's disk only: what a driver whose places are fixed ones of the home folder, the system's
// library or a tool's own folder works on.
const LOCAL: DriverMedia = { supports: ["Local"], defaults: ["Local"] };

// In the order the config lists the drivers' switches.
const manifest = {
  docker: {
    label: "Containers",
    media: { ...LOCAL, chosenIn: "docker" },
    category: "Docker",
    ownSwitch: true,
    categorySwitch: "docker",
    stops: dockerStops,
    section: "docker",
  },
  xcode: {
    label: "Xcode",
    media: { ...LOCAL, chosenIn: "xcode" },
    category: "DevTools",
    ownSwitch: true,
    categorySwitch: "devtools",
    kindSwitches: { DeleteSimulator: "simulators" },
    stops: unusedStops,
    section: "xcode",
  },
  homebrew: {
    label: "Homebrew",
    media: LOCAL,
    category: "Homebrew",
    ownSwitch: true,
    categorySwitch: "caches",
    stops: allStops,
  },
  appleData: {
    label: "macOS data",
    media: LOCAL,
    category: "AppleData",
    ownSwitch: true,
    categorySwitch: "caches",
    stops: allStops,
  },
  repos: {
    label: "Repositories",
    media: {
      // git and the search for repositories read a network or VM share as they read this disk
      // (each call there bounded: system/Places.ts, git's own time limit); there they only report,
      // since nothing that removes or runs a tool acts on a share (EFFECT_MEDIA).
      supports: ["Local", "Removable", "Network", "VmShare"],
      defaults: ["Local"],
      chosenIn: "repos",
    },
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
    media: LOCAL,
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
    media: LOCAL,
    category: "Packages",
    ownSwitch: true,
    categorySwitch: "packages",
    stops: allStops,
  },
  runtimes: {
    label: "Runtimes",
    media: LOCAL,
    category: "Runtimes",
    ownSwitch: true,
    categorySwitch: "runtimes",
    stops: allStops,
  },
  models: {
    label: "AI models",
    media: LOCAL,
    category: "Models",
    ownSwitch: true,
    categorySwitch: "models",
    stops: allStops,
  },
  devToolData: {
    label: "Developer tools' data",
    media: LOCAL,
    category: "DevToolData",
    ownSwitch: true,
    categorySwitch: "caches",
    stops: allStops,
  },
  appFootprint: {
    label: "Apps",
    media: { ...LOCAL, chosenIn: "apps" },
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
    media: {
      // File Provider's folders (iCloud Drive, ~/Library/CloudStorage) and, on this disk, what
      // tells where they are (~/Library/CloudStorage, ~/.dropbox/info.json), the legacy Dropbox
      // folder and Google Drive's cache. Its Sealed folders stand wherever it scans.
      supports: ["FileProvider", "Local"],
      defaults: ["FileProvider"],
      chosenIn: "cloud",
    },
    category: "Cloud",
    ownSwitch: true,
    categorySwitch: null,
    claimsFirst: true,
    stops: allStops,
    section: "cloud",
  },
  downloads: {
    label: "Downloads",
    media: { ...LOCAL, chosenIn: "downloads" },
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
    media: LOCAL,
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

// What a driver supports and scans by default; nothing for a driver the manifest does not know.
export const mediaOf = (driver: string): DriverMedia =>
  driverEntry(driver)?.media ?? { supports: [], defaults: [] };

// The driver whose `media` and `mounts` the section holds; null for none.
export const choosingIn = (key: SectionKey): ManifestId | null =>
  ids.find((id) => mediaOf(id).chosenIn === key) ?? null;

// A driver the manifest does not know takes the generic rule.
export const stopRulesOf = (driver: string): StopRules => driverEntry(driver)?.stops ?? allStops;

// The kinds of a driver that take the owner's own things (DriverEntry.ownersData).
export const ownersDataOf = (driver: string): ReadonlyArray<string> =>
  driverEntry(driver)?.ownersData ?? [];

export const keepHookOf = (driver: string): KeepHook | undefined => driverEntry(driver)?.keep;

// The config.json section a driver reads; null for none.
export const sectionOf = (driver: string): SectionKey | null =>
  driverEntry(driver)?.section ?? null;
