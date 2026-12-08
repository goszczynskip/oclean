// A made-up Mac for the app-footprint driver: a few installed apps (an
// Electron app with a helper, a suite sharing a group, an App Store app, a
// Setapp app, a Homebrew cask, a browser, a system app, a vendor whose own
// uninstaller must be used), their Library folders, a removed app's leftovers,
// a container we may not read, and LaunchAgents. Tests change what they need
// through `MacSpec` and survey it with the app-footprint driver and the
// residual.
import { Effect, Layer } from "effect";
import { AbsolutePath, BundleId, DAY_SECONDS, EpochSeconds } from "../../src/domain/primitives.ts";
import { appFootprintDriver } from "../../src/engine/drivers/appFootprint/driver.ts";
import {
  type AppDetails,
  AppInventory,
  type AppPolicy,
  type ContainerMetadata,
  defaultPolicy,
  type InstalledBundle,
  type LaunchAgent,
} from "../../src/engine/drivers/appFootprint/inventory.ts";
import { residualDriver } from "../../src/engine/drivers/residual/driver.ts";
import { survey } from "../../src/engine/engine.ts";
import { Host } from "../../src/engine/host.ts";
import { AppGroupId, TeamId } from "../../src/engine/ids.ts";
import { Drivers } from "../../src/engine/registry.ts";
import { appsRules } from "../../src/engine/rules/apps.ts";
import { fixedWalker, type Sized, Walker } from "../../src/engine/walker.ts";
import { HOME, lib, measured, NOW } from "./constants.ts";
import { noEvictor, noReposEnv } from "./engine.ts";

export const DAY = DAY_SECONDS;
export const TEAM = TeamId.make("ABCDE12345");

export const bundle = (
  bundleId: string,
  name: string,
  more: Partial<InstalledBundle> = {},
): InstalledBundle => ({
  bundleId: BundleId.make(bundleId),
  path: AbsolutePath.make(`/Applications/${name}.app`),
  kind: "app",
  parent: null,
  name,
  displayName: null,
  executable: name,
  teamId: TEAM,
  appGroups: [],
  store: "direct",
  electronName: null,
  ...more,
});

const SUITE = AppGroupId.make("ABCDE12345.com.acme.suite");
export const writer = bundle("com.acme.writer", "Writer", {
  appGroups: [SUITE, AppGroupId.make("group.com.acme.writer")],
  electronName: "writer",
});
export const writerHelper = bundle("com.acme.writer.helper", "Writer Helper", {
  kind: "helper",
  parent: writer.bundleId,
  path: AbsolutePath.make("/Applications/Writer.app/Contents/Frameworks/Writer Helper.app"),
});
export const sheets = bundle("com.acme.sheets", "Sheets", { appGroups: [SUITE] });
export const storeApp = bundle("com.store.reader", "Reader", { store: "appStore", teamId: null });
export const setappApp = bundle("com.vendor.tool-setapp", "Tool", {
  store: "setapp",
  teamId: null,
});
export const caskApp = bundle("org.cask.editor", "Editor", { teamId: null });
export const chrome = bundle("com.google.Chrome", "Google Chrome", { teamId: null });
export const safari = bundle("com.apple.Safari", "Safari", { store: "system", teamId: null });
export const vpn = bundle("com.cisco.secureclient.gui", "Secure Client", { teamId: null });

export const everyApp = [
  writer,
  writerHelper,
  sheets,
  storeApp,
  setappApp,
  caskApp,
  chrome,
  safari,
  vpn,
];

export const goneMeta: ContainerMetadata = {
  identifier: "com.gone.catalyst",
  applicationBundle: null,
  teamId: TeamId.make("GONE123456"),
};

export const folders: Record<string, ReadonlyArray<string>> = {
  [lib("Caches")]: [
    "com.acme.writer",
    "com.acme.writer.ShipIt",
    "com.gone.app",
    "com.1password.old",
    "Google",
    "com.apple.Safari",
  ],
  [lib("Caches/Google")]: ["Chrome"],
  [lib("Application Support")]: ["Writer", "Google", "Some Game", "com.figma.Gone"],
  [lib("Application Support/Writer")]: [
    "Cache",
    "Code Cache",
    "Local Storage",
    "Partitions",
    "Service Worker",
    "DesktopProfile",
  ],
  [lib("Application Support/Writer/Partitions")]: ["main"],
  [lib("Application Support/Writer/Partitions/main")]: ["GPUCache", "IndexedDB"],
  [lib("Application Support/Writer/Service Worker")]: ["CacheStorage", "Database"],
  [lib("Application Support/Writer/DesktopProfile")]: ["v1", "v2"],
  [lib("Application Support/Writer/DesktopProfile/v2")]: ["DawnCache"],
  [lib("Application Support/Google")]: ["Chrome", "GoogleUpdater"],
  [lib("Application Support/Google/Chrome")]: ["Default"],
  [lib("Application Support/Google/Chrome/Default")]: ["Code Cache", "Cookies"],
  [lib("Application Support/Some Game")]: ["Cache"],
  [lib("Group Containers")]: [
    "ABCDE12345.com.acme.suite",
    "group.com.acme.writer",
    "ZZZZZ99999.com.gone.group",
  ],
  [lib("Containers")]: ["com.acme.writer", "4F0C-UUID", "com.locked.app"],
  [lib("Containers/com.acme.writer/Data/Library")]: ["Caches", "Application Support"],
  [lib("Containers/com.acme.writer/Data/Library/Caches")]: ["x"],
  [lib("Preferences")]: [
    "com.acme.writer.plist",
    "com.store.reader.plist",
    "com.vendor.tool-setapp.plist",
    "org.cask.editor.plist",
    "com.cisco.secureclient.gui.plist",
  ],
  [lib("LaunchAgents")]: ["com.acme.writer.agent.plist", "com.gone.agent.plist"],
};

export const agents: ReadonlyArray<LaunchAgent> = [
  {
    plist: lib("LaunchAgents/com.acme.writer.agent.plist"),
    label: "com.acme.writer.agent",
    program: AbsolutePath.make("/Applications/Writer.app/Contents/MacOS/agent"),
    programMissing: false,
  },
  {
    plist: lib("LaunchAgents/com.gone.agent.plist"),
    label: "com.gone.agent",
    program: AbsolutePath.make("/Applications/Gone.app/Contents/MacOS/agent"),
    programMissing: true,
  },
];

export interface MacSpec {
  readonly bundles?: ReadonlyArray<InstalledBundle>;
  readonly complete?: boolean;
  readonly details?: ReadonlyMap<BundleId, AppDetails>;
  readonly policy?: AppPolicy;
  readonly answers?: Readonly<Record<string, string>>;
  readonly sizes?: ReadonlyMap<AbsolutePath, Sized>;
  readonly trashed?: Array<AbsolutePath>;
  readonly extraFolders?: Readonly<Record<string, ReadonlyArray<string>>>;
}

// What the inventory says of an app last used at `lastUsed` (null: never seen).
export const used = (lastUsed: number | null, more: Partial<AppDetails> = {}): AppDetails => ({
  lastUsed: lastUsed === null ? null : EpochSeconds.make(lastUsed),
  needsPassword: false,
  cask: null,
  ...more,
});

export const defaultDetails = new Map<BundleId, AppDetails>([
  [storeApp.bundleId, used(null, { needsPassword: true })],
  [caskApp.bundleId, used(null, { cask: "cask-editor" })],
  [chrome.bundleId, used(NOW)],
  [sheets.bundleId, used(NOW - 2 * DAY)],
]);

// The walker of these tests: a folder they give no size holds nothing (the
// engine's fixed walker says it was not sized, which makes totals unknown).
const emptyUnlessSized = (sizes: ReadonlyMap<AbsolutePath, Sized>) =>
  Layer.succeed(Walker, {
    ...fixedWalker(sizes),
    size: (paths) =>
      Effect.succeed(new Map(paths.map((path) => [path, sizes.get(path) ?? measured(0)] as const))),
  });

export const world = (spec: MacSpec = {}) =>
  Layer.mergeAll(
    Drivers.listed([appFootprintDriver, residualDriver]),
    noReposEnv,
    noEvictor,
    emptyUnlessSized(spec.sizes ?? new Map()),
    AppInventory.fixed(
      { bundles: spec.bundles ?? everyApp, complete: spec.complete ?? true },
      new Map([
        [
          lib("Containers/com.acme.writer"),
          { ...goneMeta, identifier: "com.acme.writer", teamId: TEAM },
        ],
        [lib("Containers/4F0C-UUID"), goneMeta],
      ]),
      {
        details: spec.details ?? defaultDetails,
        launchAgents: agents,
        policy: spec.policy ?? defaultPolicy,
        unreadable: [lib("Containers/com.locked.app")],
      },
    ),
    Host.fixed({
      home: HOME,
      answers: { mount: "", ...spec.answers },
      folders: { ...folders, ...spec.extraFolders },
      ...(spec.trashed === undefined ? {} : { trashed: spec.trashed }),
    }),
  );

export const surveyed = (spec: MacSpec = {}) =>
  Effect.runPromise(
    survey({ now: NOW, home: HOME, running: [], rules: appsRules }).pipe(
      Effect.provide(world(spec)),
    ),
  );

export type Surveyed = Awaited<ReturnType<typeof surveyed>>;

export const proposalsOf = (found: Surveyed, key: string, kind?: string) =>
  found.proposals.filter(
    (one) => one.owner.key === key && (kind === undefined || one.kind === kind),
  );

export const claimAt = (found: Surveyed, path: AbsolutePath) => found.map.claims.get(path);
