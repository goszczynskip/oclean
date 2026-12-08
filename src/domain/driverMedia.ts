// What each driver scans (owner decision 2026-12-08): its manifest says what its code supports and
// what it scans by default (engine/drivers/manifest.ts `media`); config.json, in the driver's own
// section, may replace the default with other media it supports (`media`) and name mount points it
// may enter besides (`mounts`). A medium it does not support, or a name that is no medium, is refused
// when the file is loaded, naming the driver, the medium and what it supports; a mount on a medium
// it does not support is never entered (its medium is known only from the mount table a run reads).
// No Node: the plugin's window edits the same keys.
// Laws: tests/oracles/configMedia.oracle.test.ts (CF7), tests/oracles/medium.oracle.test.ts (M2, M3, M5)
import {
  choosingIn,
  claimOrder,
  driverEntry,
  mediaOf,
  type SectionKey,
} from "../engine/drivers/manifest.ts";
import { sectionKeys } from "./configFile.ts";
import type { Expand } from "./configSection.ts";
import { MEDIA, type Medium } from "./medium.ts";
import { choiceRefusals, type Scan } from "./scan.ts";
import { AbsolutePath } from "./primitives.ts";

// A file of sections, as config.json is or the settings' draft of it.
type Sectioned = { readonly [K in SectionKey]?: unknown };

// A section's two keys as the file has them.
interface Chosen {
  readonly media?: ReadonlyArray<string>;
  readonly mounts?: ReadonlyArray<string>;
}

const chosenIn = (file: Sectioned | null, key: SectionKey): Chosen =>
  (file?.[key] as Chosen | undefined) ?? {};

const isMedium = (name: string): name is Medium => MEDIA.some((one) => one === name);

// What the driver scans under this file (none: its defaults). What it scans is always within what
// it supports, whatever the file says.
export const scanOf = (driver: string, file: Sectioned | null, at: Expand): Scan => {
  const media = mediaOf(driver);
  const key = media.chosenIn ?? null;
  const chosen = key === null ? {} : chosenIn(file, key);
  const named = chosen.media?.filter(isMedium) ?? media.defaults;
  return {
    driver,
    label: driverEntry(driver)?.label ?? driver,
    key,
    supports: media.supports,
    media: named.filter((medium) => media.supports.includes(medium)),
    mounts: (chosen.mounts ?? []).map((mount) => AbsolutePath.make(at(mount))),
  };
};

// What every driver of the manifest scans under this file.
export const scansOf = (file: Sectioned | null, at: Expand): ReadonlyArray<Scan> =>
  claimOrder.map((driver) => scanOf(driver, file, at));

// The sections whose `media` and `mounts` choose for a driver, with it.
const choosers = () =>
  sectionKeys.flatMap((key) => {
    const driver = choosingIn(key);
    return driver === null ? [] : [{ key, driver }];
  });

// Law CF7: each medium the file names for a driver that is no medium or one it does not support,
// named with the driver and what it supports. Empty when every one may be scanned.
export const mediaRefusals = (file: Sectioned): ReadonlyArray<string> =>
  choosers().flatMap(({ key, driver }) =>
    choiceRefusals(
      key,
      {
        id: driver,
        label: driverEntry(driver)?.label ?? driver,
        supports: mediaOf(driver).supports,
      },
      chosenIn(file, key).media ?? [],
    ),
  );

// One driver's choice as the settings show it: what it supports, what it scans by default, what
// the file chooses (`media` null: its defaults) and the mounts it names, as written.
export interface ScanRow {
  readonly key: SectionKey;
  readonly driver: string;
  readonly label: string;
  readonly supports: ReadonlyArray<Medium>;
  readonly defaults: ReadonlyArray<Medium>;
  readonly media: ReadonlyArray<string> | null;
  readonly mounts: ReadonlyArray<string>;
}

// Every driver whose choice the file makes, in the file's order of sections.
export const scanRows = (file: Sectioned): ReadonlyArray<ScanRow> =>
  choosers().map(({ key, driver }) => {
    const chosen = chosenIn(file, key);
    const media = mediaOf(driver);
    return {
      key,
      driver,
      label: driverEntry(driver)?.label ?? driver,
      supports: media.supports,
      defaults: media.defaults,
      media: chosen.media ?? null,
      mounts: chosen.mounts ?? [],
    };
  });

const withChosen = <F extends Sectioned>(file: F, key: SectionKey, chosen: Chosen): F => ({
  ...file,
  [key]: { ...(file[key] as object | undefined), ...chosen },
});

// The file with the medium scanned by the section's driver (`on`) or not; the defaults are where a
// file without `media` starts.
export const withMedium = <F extends Sectioned>(
  file: F,
  row: ScanRow,
  medium: Medium,
  on: boolean,
): F => {
  const now = row.media ?? row.defaults;
  const rest = now.filter((one) => one !== medium);
  return withChosen(file, row.key, { media: on ? [...rest, medium] : rest });
};

// The file with the mount named for the section's driver (`on`) or not, never twice.
export const withMount = <F extends Sectioned>(
  file: F,
  row: ScanRow,
  mount: string,
  on: boolean,
): F => {
  const rest = row.mounts.filter((one) => one !== mount);
  return withChosen(file, row.key, { mounts: on ? [...rest, mount] : rest });
};
