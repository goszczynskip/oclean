// Whether an owner is kept, and by what, told once for every client (the panel only shows it): a
// kept owner is never planned for removal (its driver withholds it with withheld.ts keptReason);
// the panel shows it locked, with `reason`, in its category's Kept group. Not in withheld.ts: this
// reads config.json's sections (drivers/manifest.ts), whose stop rules read withheld.ts.
import { expand } from "../domain/config.ts";
import type { ConfigFile } from "../domain/configFile.ts";
import { keepEntryOf, keepListOf, listsEntry } from "../domain/keepList.ts";
import { protectsAny } from "../domain/pathPattern.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import { appHolds, type HoldRecord, repoHolds } from "../domain/records.ts";
import type { ItemKept } from "../domain/measureItem.ts";
import { isRunningReason } from "./protection.ts";
import type { Stop } from "./stops.ts";
import { CONFIG_KEY, keptReason } from "./withheld.ts";

// An owner whose every way is withheld, one of them because it is or holds what runs this cleanup
// (protection.ts runningReason): kept, as one the owner keeps is. Null for any other owner, one
// with a way left included (macOS's own apps with nothing to do are not kept, only idle).
export const keptByRunning = (stops: ReadonlyArray<Stop>): ItemKept | null => {
  if (stops.some((stop) => stop.blocked === null)) return null;
  const reason = stops
    .map((stop) => stop.blocked)
    .find((blocked): blocked is string => blocked !== null && isRunningReason(blocked));
  return reason === undefined ? null : { by: "Running", reason, listed: false };
};

// Why an owner its section's keep list names is kept.
export const configKeptReason = (section: string) =>
  keptReason(section as keyof typeof CONFIG_KEY, "Config");

const heldBy = (driver: string, ownerKey: string, holds: ReadonlyArray<HoldRecord>) => {
  if (driver === "repos") return repoHolds(holds).some((hold) => hold.path === ownerKey);
  if (driver === "appFootprint") return appHolds(holds).some((hold) => hold.bundleId === ownerKey);
  return false;
};

// Whether the owner with this item key (`<driver>/<key>`) is kept, config.json first: by its
// driver's keep list (an entry, or a glob of repos.keep), or by a hold. Null when it is not, or
// its driver keeps nothing.
export const keptOwner =
  (file: ConfigFile, home: AbsolutePath, holds: ReadonlyArray<HoldRecord>) =>
  (itemKey: string): ItemKept | null => {
    const slash = itemKey.indexOf("/");
    const driver = itemKey.slice(0, slash);
    const ownerKey = itemKey.slice(slash + 1);
    const declared = keepListOf(driver);
    if (declared === null) return null;
    const at = expand(home);
    const section = declared.section as keyof typeof CONFIG_KEY;
    const entries = declared.list.entries(file[declared.section]);
    const entry = keepEntryOf(itemKey, home);
    const listed = entry !== null && listsEntry(file, entry, at);
    const byConfig = declared.list.globs
      ? protectsAny(
          ownerKey,
          entries.map((one) => at(one)),
        )
      : entries.some((one) => declared.list.ownerKeyOf(one, at) === ownerKey);
    if (byConfig) return { by: "Config", reason: keptReason(section, "Config"), listed };
    return heldBy(driver, ownerKey, holds)
      ? { by: "Hold", reason: keptReason(section, "Hold"), listed: false }
      : null;
  };
