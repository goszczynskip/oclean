// config.json `apps`: the apps never proposed, and how long unused an app is before it is proposed
// for uninstalling. Loaded without the driver (drivers/manifest.ts); no Node.
import { Schema } from "effect";
import { about, Days, defineSection, scanFields } from "../../../domain/configSection.ts";
import { BundleId, DAY_SECONDS } from "../../../domain/primitives.ts";

const isBundleId = Schema.is(BundleId);

export interface AppsConfig {
  readonly keep: ReadonlyArray<BundleId>;
  // In seconds.
  readonly unusedAge: number;
}

export const appsSection = defineSection({
  schema: Schema.Struct({
    ...scanFields,
    keep: Schema.Array(BundleId).annotate(
      about(
        "apps never uninstalled, by bundle identifier (it survives moving or renaming them); the Disk panel's Ignore adds here",
      ),
    ),
    unused_days: Days.annotate(about("an app unused this long is proposed for uninstalling")),
  }),
  optional: false,
  about: "installed apps",
  keep: {
    driver: "appFootprint",
    entryOf: (ownerKey) => (isBundleId(ownerKey) ? ownerKey : null),
    ownerKeyOf: (entry) => entry,
    globs: false,
    entries: (section) => section.keep,
  },
  folders: () => ({}),
  resolve: (section): AppsConfig => ({
    keep: section.keep,
    unusedAge: section.unused_days * DAY_SECONDS,
  }),
});
