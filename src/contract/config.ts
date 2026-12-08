// No Node here: the plugin's window edits config drafts with ConfigFile.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { ConfigFile } from "../domain/configFile.ts";
import {
  AbsolutePath,
  BundleId,
  Bytes,
  ConfigRevisionId,
  EpochSeconds,
  NonNegativeInt,
} from "../domain/primitives.ts";
import { AppSighting, HoldOrigin } from "../domain/records.ts";
import { StepCategory } from "../domain/step.ts";

// The file and the revision the store recorded for it; null config and
// revision without a file.
export const ConfigJson = Schema.Struct({
  path: Schema.String,
  config: Schema.NullOr(ConfigFile),
  revision: Schema.NullOr(ConfigRevisionId),
});
export type ConfigJson = typeof ConfigJson.Type;

// One entry of a driver's keep list (domain/keepList.ts): its section and driver, the entry as the
// file writes it, the item key it names, what the newest measurement calls that owner (else the
// entry), its category there and where its item is (an app's bundle, for its icon).
export const KeepListEntry = Schema.Struct({
  section: Schema.String,
  driver: Schema.String,
  value: Schema.String,
  key: Schema.String,
  label: Schema.String,
  category: Schema.NullOr(StepCategory),
  path: Schema.NullOr(Schema.String),
  // Why it is kept, as the panel's lock says it (engine/withheld.ts keptReason).
  reason: Schema.String,
});
export type KeepListEntry = typeof KeepListEntry.Type;

// What `cleanup ignore` prints: every keep list's entries, in the file's order.
export const KeepListJson = Schema.Struct({
  path: Schema.String,
  entries: Schema.Array(KeepListEntry),
});
export type KeepListJson = typeof KeepListJson.Type;

// A folder of the home directory, how many repositories it holds and how
// many of them are idle; a candidate scan root lists its subfolders too.
export const Folder = Schema.Struct({
  path: AbsolutePath,
  repos: NonNegativeInt,
  idle: NonNegativeInt,
});
export type Folder = typeof Folder.Type;

export const Candidate = Schema.Struct({ ...Folder.fields, folders: Schema.Array(Folder) });
export type Candidate = typeof Candidate.Type;

export const DiscoverJson = Schema.Array(Candidate);
export type DiscoverJson = typeof DiscoverJson.Type;

// Why an app is kept: config.json names it, or the owner holds it (from the
// command line, a decision on a step, or the GUI), for good or until a date.
export const AppKept = Schema.Union([
  Schema.TaggedStruct("Config", {}),
  Schema.TaggedStruct("Hold", { origin: HoldOrigin, until: Schema.NullOr(EpochSeconds) }),
]);
export type AppKept = typeof AppKept.Type;

// An installed app with its size, its icon (a base64 PNG), how it is kept,
// and whether it went unopened for apps.unused_days (or was never seen used).
export const AppView = Schema.Struct({
  ...AppSighting.fields,
  name: Schema.String,
  bytes: Bytes,
  icon: Schema.NullOr(Schema.String),
  kept: Schema.NullOr(AppKept),
  unused: Schema.Boolean,
});
export type AppView = typeof AppView.Type;

export const AppsJson = Schema.Array(AppView);
export type AppsJson = typeof AppsJson.Type;

// For each path asked, the icon (a 64 px PNG, base64) of the app the newest
// measurement says owns it; null for any other path.
export const AppIconsJson = Schema.Struct({
  icons: Schema.Array(
    Schema.Struct({ bundlePath: Schema.String, png: Schema.NullOr(Schema.String) }),
  ),
});
export type AppIconsJson = typeof AppIconsJson.Type;

// What `keep` prints: each repository kept (until when, null for good; the
// archive it was restored from; whether that archive is gone now; how many
// waiting steps it withdrew), or the app kept; with --release, what was
// released.
export const KeptJson = Schema.Array(
  Schema.Struct({
    path: AbsolutePath,
    until: Schema.NullOr(EpochSeconds),
    restoredFrom: Schema.NullOr(AbsolutePath),
    archiveDeleted: Schema.Boolean,
    withdrawn: NonNegativeInt,
  }),
);
export type KeptJson = typeof KeptJson.Type;

export const KeptAppJson = Schema.Struct({
  bundleId: BundleId,
  label: Schema.NullOr(Schema.String),
  path: Schema.NullOr(AbsolutePath),
  until: Schema.NullOr(EpochSeconds),
  withdrawn: NonNegativeInt,
});
export type KeptAppJson = typeof KeptAppJson.Type;

export const ReleasedJson = Schema.Array(Schema.Struct({ path: AbsolutePath }));
export type ReleasedJson = typeof ReleasedJson.Type;

export const ReleasedAppJson = Schema.Struct({ bundleId: BundleId });
export type ReleasedAppJson = typeof ReleasedAppJson.Type;
