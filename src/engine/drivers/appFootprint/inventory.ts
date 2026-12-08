// A platform service, so the driver is tested with a fixed one.
//
// LATER(engine): the macOS layer (CORE) — walk /Applications (depth 3, Setapp
// and Utilities included), ~/Applications, Setapp's own folder, Caskroom; read
// Info.plist; `codesign -d --entitlements - --xml` and `codesign -dv` (cached
// by bundle mtime); app.asar's package.json; containers' metadata with
// `plutil -extract MCMMetadataIdentifier raw` (Unreadable when TCC refuses);
// LaunchAgents' Label and Program/ProgramArguments[0]; details from
// system/Apps.ts (lastUsed, needsPassword); policy from Settings (apps.keep,
// apps.unused_days) and the Store's active app holds. Any root that fails to read
// makes the inventory incomplete.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Context, Effect, Layer, Schema } from "effect";
import { AbsolutePath, BundleId, DAY_SECONDS, EpochSeconds } from "../../../domain/primitives.ts";
import { AppGroupId, TeamId } from "../../ids.ts";

const BundleKind = Schema.Literals(["app", "extension", "helper"]);

export const InstalledBundle = Schema.Struct({
  bundleId: BundleId,
  path: AbsolutePath,
  kind: BundleKind,
  // The bundle it is nested in; null for a top-level app.
  parent: Schema.NullOr(BundleId),
  name: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  executable: Schema.NullOr(Schema.String),
  teamId: Schema.NullOr(TeamId),
  appGroups: Schema.Array(AppGroupId),
  store: Schema.Literals(["appStore", "setapp", "direct", "system"]),
  electronName: Schema.NullOr(Schema.String),
});
export type InstalledBundle = typeof InstalledBundle.Type;

export interface Inventory {
  readonly bundles: ReadonlyArray<InstalledBundle>;
  // Every root was read. An incomplete inventory never calls anything a
  // leftover: an app on an unreadable root would look uninstalled.
  readonly complete: boolean;
}

export const ContainerMetadata = Schema.Struct({
  identifier: Schema.String,
  // Parameters.application_bundle; null when absent.
  applicationBundle: Schema.NullOr(AbsolutePath),
  teamId: Schema.NullOr(TeamId),
});
export type ContainerMetadata = typeof ContainerMetadata.Type;

// What reading a container's metadata found. Unreadable (no Full Disk Access)
// is never Missing: an unreadable container is never called a leftover.
export type MetadataRead =
  | { readonly _tag: "Found"; readonly metadata: ContainerMetadata }
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Unreadable" };

// What the driver asks about one app when it proposes to uninstall it.
export const AppDetails = Schema.Struct({
  // Spotlight's last-used date or the newest state macOS wrote for it.
  lastUsed: Schema.NullOr(EpochSeconds),
  // The app or its folder is not the owner's to change (App Store apps).
  needsPassword: Schema.Boolean,
  // The Homebrew cask that installed it; its --zap knows the footprint.
  cask: Schema.NullOr(Schema.String),
});
export type AppDetails = typeof AppDetails.Type;

// A user LaunchAgent: its plist, label and the program it starts.
export const LaunchAgent = Schema.Struct({
  plist: AbsolutePath,
  label: Schema.String,
  program: Schema.NullOr(AbsolutePath),
  // The program is provably missing (absolute, not on /Volumes, its nearest
  // ancestor searchable); false when it exists or we could not tell.
  programMissing: Schema.Boolean,
});
export type LaunchAgent = typeof LaunchAgent.Type;

// What the owner wants kept, and how long unused makes an app unused.
export interface AppPolicy {
  // apps.keep, and the apps the owner holds (active holds): either keeps
  // an app; the reason it shows tells them apart (engine/withheld.ts).
  readonly keep: ReadonlyArray<BundleId>;
  readonly held: ReadonlyArray<BundleId>;
  // apps.unused_days, in seconds.
  readonly unusedFor: number;
}

export interface AppInventoryApi {
  readonly inventory: Effect.Effect<Inventory>;
  readonly containerMetadata: (container: AbsolutePath) => Effect.Effect<MetadataRead>;
  readonly details: (app: InstalledBundle) => Effect.Effect<AppDetails>;
  readonly launchAgents: Effect.Effect<ReadonlyArray<LaunchAgent>>;
  readonly policy: Effect.Effect<AppPolicy>;
}

interface FixedExtras {
  readonly details?: ReadonlyMap<BundleId, AppDetails>;
  readonly launchAgents?: ReadonlyArray<LaunchAgent>;
  readonly policy?: AppPolicy;
  readonly unreadable?: ReadonlyArray<AbsolutePath>;
}

const noDetails: AppDetails = { lastUsed: null, needsPassword: false, cask: null };
export const defaultPolicy: AppPolicy = { keep: [], held: [], unusedFor: 180 * DAY_SECONDS };

export class AppInventory extends Context.Service<AppInventory, AppInventoryApi>()(
  "mac-cleanup/engine/AppInventory",
) {
  // A machine whose apps are the test's; unknown apps were never used.
  static readonly fixed = (
    inventory: Inventory,
    metadata: ReadonlyMap<AbsolutePath, ContainerMetadata> = new Map(),
    extras: FixedExtras = {},
  ) =>
    Layer.succeed(AppInventory, {
      inventory: Effect.succeed(inventory),
      containerMetadata: (container) => {
        if (extras.unreadable?.includes(container)) return Effect.succeed({ _tag: "Unreadable" });
        const found = metadata.get(container);
        return Effect.succeed(
          found === undefined ? { _tag: "Missing" } : { _tag: "Found", metadata: found },
        );
      },
      details: (app) => Effect.succeed(extras.details?.get(app.bundleId) ?? noDetails),
      launchAgents: Effect.succeed(extras.launchAgents ?? []),
      policy: Effect.succeed(extras.policy ?? defaultPolicy),
    });
}
