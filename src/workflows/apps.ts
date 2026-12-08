// Sizes and icons are measured once per app version and remembered, so only new or updated apps
// cost time. Apps are known by bundle id.
import { Effect } from "effect";
import type { Config } from "../domain/config.ts";
import type { BundleId, Bytes } from "../domain/primitives.ts";
import { EpochSeconds } from "../domain/primitives.ts";
import {
  type AppHold,
  appHolds,
  type AppMeasure,
  type AppSighting,
  type HoldOrigin,
} from "../domain/records.ts";
import { nowSeconds } from "../system/clock.ts";
import { Apps, appName } from "../system/Apps.ts";
import { Disk } from "../system/Disk.ts";
import { Settings } from "../system/Settings.ts";
import { Store } from "../store/Store.ts";

// Why an app is kept: config.json names it, or the owner holds it (from the
// command line, a decision on a step, or the GUI), for good or until a date.
export type AppKept =
  | { readonly _tag: "Config" }
  | {
      readonly _tag: "Hold";
      readonly origin: HoldOrigin;
      readonly until: EpochSeconds | null;
    };

export interface AppView extends AppSighting {
  readonly name: string;
  readonly bytes: Bytes;
  readonly icon: string | null;
  // Kept apps are never proposed for the Trash.
  readonly kept: AppKept | null;
  // Not opened for apps.unused_days, or never seen used.
  readonly unused: boolean;
}

// How an app is kept, config first; null when it is not.
export const keptOf = (
  bundleId: BundleId,
  config: Config,
  holds: ReadonlyArray<AppHold>,
): AppKept | null => {
  if (config.apps.keep.includes(bundleId)) return { _tag: "Config" };
  const hold = holds.find((one) => one.bundleId === bundleId);
  return hold === undefined ? null : { _tag: "Hold", origin: hold.origin, until: hold.until };
};

// The config and the active app holds, read together.
const keeping = Effect.gen(function* () {
  const { config } = yield* Settings;
  const now = yield* nowSeconds;
  const holds = appHolds(yield* (yield* Store).activeHolds(now));
  return { config, now, holds };
});

const measured = (app: AppSighting, known: ReadonlyMap<string, AppMeasure>) =>
  Effect.gen(function* () {
    const found = known.get(app.path);
    if (found?.modified === app.modified && found.bundleId === app.bundleId) return found;
    const measure: AppMeasure = {
      path: app.path,
      bundleId: app.bundleId,
      modified: app.modified,
      bytes: yield* (yield* Disk).size(app.path),
      icon: yield* (yield* Apps).icon(app.path),
    };
    yield* (yield* Store).recordAppMeasure(measure);
    return measure;
  });

// Unused apps first, then the largest.
const order = (a: AppView, b: AppView) =>
  Number(b.unused) - Number(a.unused) || b.bytes - a.bytes || a.name.localeCompare(b.name);

export const listApps = Effect.gen(function* () {
  const { config, now, holds } = yield* keeping;
  const before = EpochSeconds.make(now - config.apps.unusedAge);
  const installed = yield* (yield* Apps).installed;
  const known = yield* (yield* Store).appMeasures;
  const views = yield* Effect.forEach(
    installed,
    (app) =>
      measured(app, known).pipe(
        Effect.map((measure): AppView => ({
          path: app.path,
          bundleId: app.bundleId,
          lastUsed: app.lastUsed,
          modified: app.modified,
          name: appName(app.path),
          bytes: measure.bytes,
          icon: measure.icon,
          kept: keptOf(app.bundleId, config, holds),
          unused: app.lastUsed === null || app.lastUsed < before,
        })),
      ),
    { concurrency: 8 },
  );
  return views.toSorted(order);
});

// The apps not opened for apps.unused_days that the owner does not keep.
export const unusedApps = Effect.gen(function* () {
  const { config, now, holds } = yield* keeping;
  const unused = yield* (yield* Apps).unused(
    EpochSeconds.make(now - config.apps.unusedAge),
    config.apps.keep,
  );
  return unused.filter((app) => keptOf(app.bundleId, config, holds) === null);
});
