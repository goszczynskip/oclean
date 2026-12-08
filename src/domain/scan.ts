// What one driver scans (owner decision 2026-12-08), decided from where each path is
// (domain/medium.ts): the media it chose and the mounts it named, never beyond what it supports;
// and what is said of a place, a root or a proposal outside it.
// Laws: tests/oracles/medium.oracle.test.ts (M2, M3, M5), tests/oracles/configMedia.oracle.test.ts (CF7)
import { isAtOrUnder, tilde } from "./paths.ts";
import type { AbsolutePath } from "./primitives.ts";
import {
  describeMedium,
  MEDIA,
  type Medium,
  type MediumAt,
  type MediumOf,
  mediumWords,
} from "./medium.ts";

// A driver's scan: the media it chose, its manifest's defaults
// unless its config section's `media` replaces them, and the mount points or folders its section's
// `mounts` names besides; never more than it `supports` (what its code can safely work on), however
// it was chosen. `key` is the section whose `media` and `mounts` choose; null when the driver's
// choice is fixed.
export interface Scan {
  readonly driver: string;
  readonly label: string;
  readonly key: string | null;
  readonly supports: ReadonlyArray<Medium>;
  readonly media: ReadonlyArray<Medium>;
  readonly mounts: ReadonlyArray<AbsolutePath>;
}

// The path is on a place `mount` names: at or under it, on the same medium and place (a mount
// inside it is another place, named on its own).
const onNamed = (where: MediumOf, path: string, at: MediumAt, mount: AbsolutePath) => {
  if (!isAtOrUnder(path, mount)) return false;
  const named = where(mount);
  return named.medium === at.medium && named.place === at.place;
};

// Law M2: the driver scans the path: its medium is one the driver supports, and one it chose or on
// a mount it named.
export const covers = (scan: Scan, where: MediumOf, path: string) => {
  const at = where(path);
  if (!scan.supports.includes(at.medium)) return false;
  return (
    scan.media.includes(at.medium) || scan.mounts.some((mount) => onNamed(where, path, at, mount))
  );
};

const quoted = (words: ReadonlyArray<string>) => words.map((one) => `"${one}"`).join(", ");

// What the owner adds to the driver's section for it to scan the place: `add "Removable" to
// repos.media or "/Volumes/USB" to repos.mounts`.
const howToAdd = (scan: Scan, at: MediumAt, home: string) =>
  `add "${at.medium}" to ${scan.key}.media or "${tilde(at.place ?? "/", home)}" to ${scan.key}.mounts`;

// Why a place no driver scans is not read: "is a VM share (OrbStack, nfs): no driver is set to scan
// it: add "VmShare" to repos.media or "~/OrbStack" to repos.mounts"; "…: no driver works there"
// when no driver supports its medium.
export const notScannedReason = (at: MediumAt, scans: ReadonlyArray<Scan>, home: string) => {
  const able = scans.filter((scan) => scan.key !== null && scan.supports.includes(at.medium));
  return able.length === 0
    ? `is ${describeMedium(at)}: no driver works there`
    : `is ${describeMedium(at)}: no driver is set to scan it: ${able
        .map((scan) => howToAdd(scan, at, home))
        .join("; or ")}`;
};

// The media a driver supports, in words: "this Mac's disk, an external disk and a network mount".
const supportedWords = (scan: Scan) => {
  const words = scan.supports.map(mediumWords);
  return words.length < 2
    ? (words[0] ?? "nothing")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
};

// Why a folder the owner named for a driver (`repos.roots`) is not scanned; null when it is.
export const rootRefusal = (scan: Scan, where: MediumOf, path: string, home: string) => {
  if (covers(scan, where, path)) return null;
  const at = where(path);
  const on = `is on ${describeMedium(at)}`;
  return scan.supports.includes(at.medium) && scan.key !== null
    ? `${on}: ${scan.label} is not set to scan it: ${howToAdd(scan, at, home)}`
    : `${on}: ${scan.label} works only on ${supportedWords(scan)}, so it is not scanned`;
};

// Why a driver's proposal may not name the path (law M2); null when it may.
export const scanRefusal = (scan: Scan, where: MediumOf, path: string, home: string) => {
  if (covers(scan, where, path)) return null;
  const at = where(path);
  const on = `${tilde(path, home)} is on ${describeMedium(at)}`;
  return scan.supports.includes(at.medium)
    ? `${on}, where ${scan.label} is not set to scan`
    : `${on}, where ${scan.label} does not work`;
};

// Why config.json's choice for a driver is refused (law CF7): a name that is no medium, or one the
// driver does not support. "repos.media: Repositories (repos) cannot scan "System" (a system
// volume): it supports "Local", "Removable", "Network", "VmShare"". Empty when every one may be.
export const choiceRefusals = (
  key: string,
  driver: { readonly id: string; readonly label: string; readonly supports: ReadonlyArray<Medium> },
  media: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  media.flatMap((name) => {
    const medium = MEDIA.find((one) => one === name);
    if (medium === undefined) {
      return [`${key}.media: "${name}" is no medium (one of ${quoted(MEDIA)})`];
    }
    return driver.supports.includes(medium)
      ? []
      : [
          `${key}.media: ${driver.label} (${driver.id}) cannot scan "${medium}" (${mediumWords(medium)}): it supports ${quoted(driver.supports)}`,
        ];
  });
