// The composition root (lint: local/provide-only-in-root).
import { Effect, Layer } from "effect";
import { nowSeconds } from "../system/clock.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import { DiskUsage } from "../strategy/DiskUsage.ts";
import { githubPullRequests } from "../strategy/github/pullRequests.ts";
import { macDiskUsage } from "../strategy/macos/volume.ts";
import { AppControl } from "../system/AppControl.ts";
import { Apps } from "../system/Apps.ts";
import { Archiver } from "../system/Archiver.ts";
import { Branches } from "../system/Branches.ts";
import { ConfigFiles } from "../system/ConfigFiles.ts";
import { Disk } from "../system/Disk.ts";
import { Git } from "../system/Git.ts";
import { Lock } from "../system/Lock.ts";
import { Machine } from "../system/Machine.ts";
import { Messenger } from "../system/Messenger.ts";
import { Progress } from "../system/Progress.ts";
import { Place, type PlaceApi } from "../system/Place.ts";
import { Settings } from "../system/Settings.ts";
import { Store } from "../store/Store.ts";
import { AppInventory } from "../engine/drivers/appFootprint/inventory.ts";
import { GuardProbes } from "../engine/guardEval.ts";
import { Host } from "../engine/host.ts";
import type { Platform as EnginePlatform } from "../engine/ids.ts";
import { macAppInventory } from "../engine/macos/appInventory.ts";
import { liveRunner, macGuardProbes } from "../engine/macos/guardProbes.ts";
import { Drivers, platformScans } from "../engine/registry.ts";
import { scansOf } from "../domain/driverMedia.ts";
import { expand } from "../domain/config.ts";
import type { Scan } from "../domain/scan.ts";
import { Places } from "../system/Places.ts";
import { tracedDriver, tracedWalker } from "../engine/traced.ts";
import { Walker } from "../engine/walker.ts";
import { duWalker } from "../engine/walkerDu.ts";
import { ReposEnv } from "../engine/drivers/repos/env.ts";
import { CloudEvictor } from "../engine/evictor.ts";
import { macCloudEvictor } from "../engine/macos/cloudEvictor.ts";
import { Surveyed } from "../plan/surveyed.ts";

export interface LiveOptions {
  // Record config.json in the store as its newest revision, if it changed. A
  // command that must change nothing, such as scan, passes false.
  readonly sync?: boolean;
  // Report each phase of a long command on stderr (`measure --progress`).
  readonly progress?: boolean;
  // What the command changes; a read-only program refuses it (Place.ts).
  readonly changes?: string;
}

// The services a command is given, built once its --config is known, and
// what it changes (a read-only program refuses it before it starts).
export interface Services<ROut, E> {
  readonly layer: (configFile: string) => Layer.Layer<ROut, E>;
  readonly changes?: string;
}

// Platform strategies: each tool that differs by platform is a service, and
// each platform picks a layer for it here. Another platform's tool is a new
// file under src/strategy/ and one more entry in these tables.
type Platform = NodeJS.Platform;

const diskUsageLayer = (platform: Platform, home: AbsolutePath) =>
  platform === "darwin" ? macDiskUsage(home) : DiskUsage.none(home);

export interface StrategyChoice {
  readonly platform: Platform;
  readonly home: AbsolutePath;
}

export const strategyLayer = (choice: StrategyChoice) =>
  Layer.mergeAll(diskUsageLayer(choice.platform, choice.home), githubPullRequests);

// A machine whose guards can tell nothing: every guard that asks it stops.
const cannotTell = Layer.succeed(GuardProbes, {
  processes: Effect.succeed(null),
  identity: () => Effect.succeed(null),
  newestChange: () => Effect.succeed(null),
  realPath: () => Effect.succeed(null),
  openFiles: () => Effect.succeed(null),
  bundleIdAt: () => Effect.succeed(null),
  installed: () => Effect.succeed(null),
  onPath: () => Effect.succeed(null),
  unsynced: () => Effect.succeed(null),
  bootedSimulators: Effect.succeed(null),
  medium: () => Effect.succeed(null),
});

// The engine: the platform's drivers (engine/registry.ts), the machine they
// work on, the walker with its size cache in the store, the repositories'
// services (git, the code host, the archives), and the one survey.
export const engineLayer = (platform: Platform, place: PlaceApi) => {
  const { home } = place;
  const inventory =
    platform === "darwin"
      ? macAppInventory(liveRunner, home, place.confined)
      : AppInventory.fixed({ bundles: [], complete: false });
  const probes =
    platform === "darwin" ? macGuardProbes(liveRunner, place.confined ? home : null) : cannotTell;
  const duWalked = Layer.unwrap(
    Effect.gen(function* () {
      const store = yield* Store;
      return duWalker(
        home,
        {
          known: store.cachedSizes.pipe(Effect.orElseSucceed(() => new Map())),
          record: (sizes) => store.recordSizes(sizes).pipe(Effect.ignore),
        },
        yield* nowSeconds,
      );
    }),
  );
  const walker = Layer.effect(Walker, Effect.map(Effect.service(Walker), tracedWalker)).pipe(
    Layer.provide(duWalked),
  );
  // The eviction helper is built into the program's state folder.
  const evictor =
    platform === "darwin"
      ? macCloudEvictor(place.state)
      : CloudEvictor.unavailable("evicting cloud files needs macOS");
  // Each driver call in a span of its own (engine/traced.ts).
  const drivers = Layer.effect(
    Drivers,
    Effect.map(Effect.service(Drivers), ({ all }) => ({
      all: all.map((driver) => tracedDriver(driver)),
    })),
  ).pipe(Layer.provide(Drivers.forPlatform(platform as EnginePlatform)));
  const machine = Layer.mergeAll(
    drivers,
    Host.placed(place),
    inventory,
    walker,
    ReposEnv.layer,
    evictor,
  );
  return Layer.mergeAll(probes, Surveyed.layer).pipe(Layer.provideMerge(machine));
};

// The store where the Place keeps it; read-only, a database of another
// migration history is refused rather than set aside.
const placedStore = (place: PlaceApi) =>
  Store.layer(place.database, place.readOnly ? "Refuse" : "SetAside");

// The store, with config.json recorded in it when `sync` asks for that.
const storeLayer = (place: PlaceApi, sync: boolean) => {
  const store = placedStore(place);
  if (!sync) return store;
  const recorded = Layer.effectDiscard(
    Effect.gen(function* () {
      const { file } = yield* Settings;
      yield* (yield* Store).syncConfigRevision(file, yield* nowSeconds);
    }),
  );
  return recorded.pipe(Layer.provideMerge(store));
};

// This run's places: the mount table read once, every folder read through them; only where this
// platform's drivers scan, as config.json chooses (none: their defaults), is walked
// (system/Places.ts).
const placesOf = <R>(scans: (home: AbsolutePath) => Effect.Effect<ReadonlyArray<Scan>, never, R>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const { home } = yield* Place;
      const all = yield* scans(home);
      return Places.live({ home, scans: platformScans(process.platform as EnginePlatform, all) });
    }),
  );

const configuredPlaces = placesOf(() =>
  Effect.map(Effect.service(Settings), (one) => one.config.scans),
);

// Before there is a config (`discover`): every driver's defaults.
const defaultPlaces = placesOf((home) => Effect.succeed(scansOf(null, expand(home))));

// The program's own system services, shared by the commands and the engine.
const system = <E, R>(places: Layer.Layer<Places, E, R>) =>
  Layer.unwrap(
    Effect.map(Effect.service(Place), (place) =>
      Layer.mergeAll(Git.Live, Branches.Live, Disk.placed(place), Archiver.Live),
    ),
  ).pipe(Layer.provideMerge(places));

// Closing apps as their profiles say; a confined program closes only the apps of its own home
// (a fixture's throwaway app, Place.ts).
const appControl = Layer.unwrap(
  Effect.map(Effect.service(Place), (place) => {
    if (place.confined && process.platform === "darwin") return AppControl.confined(place.home);
    if (place.confined) return AppControl.unavailable("a confined cleanup quits no app");
    return process.platform === "darwin"
      ? AppControl.live()
      : AppControl.unavailable("quitting apps needs macOS");
  }),
);

const liveLayer = (configFile: string, options: LiveOptions) => {
  const settings = Settings.layer(configFile).pipe(Layer.provide(ConfigFiles.Live));
  const services = system(configuredPlaces.pipe(Layer.provide(settings)));
  const fromSettings = Layer.unwrap(
    Effect.gen(function* () {
      const place = yield* Place;
      // A read-only program records nothing, not even the config's revision.
      const store = storeLayer(place, (options.sync ?? true) && !place.readOnly);
      const strategies = strategyLayer({ platform: process.platform, home: place.home });
      return Layer.mergeAll(Lock.layer(place.lockFile), engineLayer(process.platform, place)).pipe(
        Layer.provideMerge(strategies),
        Layer.provideMerge(Apps.layer(place)),
        Layer.provideMerge(store),
      );
    }),
  ).pipe(Layer.provide(Layer.mergeAll(settings, services)));
  return Layer.mergeAll(
    settings,
    fromSettings,
    services,
    appControl,
    ConfigFiles.Live,
    Messenger.Live,
    Machine.layer(process.platform),
    Progress.layer(options.progress ?? false),
  ).pipe(Layer.provideMerge(Place.layer));
};

// Every service a run needs.
export const live = (options: LiveOptions = {}) => ({
  layer: (configFile: string) => liveLayer(configFile, options),
  ...(options.changes === undefined ? {} : { changes: options.changes }),
});

// The config file as written and the store where the Place keeps it, for the
// commands that work without a valid config (`config`, `ignore`) or read only
// the store (`app-icon`).
export const configAndStore = (changes?: string) => ({
  layer: () =>
    Layer.mergeAll(
      ConfigFiles.Live,
      Layer.unwrap(Effect.map(Effect.service(Place), placedStore)),
    ).pipe(Layer.provideMerge(Place.layer)),
  ...(changes === undefined ? {} : { changes }),
});

// The config file as written, the disk and git, for `discover`, which runs
// before there is a config.
export const configAndDisk = () => ({
  layer: () =>
    Layer.mergeAll(ConfigFiles.Live, system(defaultPlaces)).pipe(Layer.provideMerge(Place.layer)),
});
