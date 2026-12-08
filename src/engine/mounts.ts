// macOS has no structured mount listing (no `mount -p`; `diskutil` knows only disks, not
// CoreDevice's DeviceFS or autofs), so each `/sbin/mount` line "<device> on <mount point> (<type>,
// …)" is split here. A device or mount point may itself contain " on /": the split whose path is a
// mount point (another device than its parent) wins, else the first.
import { dirname } from "node:path";
import { Effect, Schema } from "effect";
import { AbsolutePath } from "../domain/primitives.ts";

export interface Mount {
  readonly path: AbsolutePath;
  readonly fsType: string;
}

const decodePath = Schema.decodeUnknownOption(AbsolutePath);

// Every way the line can be read, the first " on /" first.
export const mountCandidates = (line: string): ReadonlyArray<Mount> => {
  const options = / \(([^()]*)\)$/.exec(line);
  if (options === null) return [];
  const fsType = (options[1] ?? "").split(",")[0]?.trim() ?? "";
  const head = line.slice(0, options.index);
  const found: Array<Mount> = [];
  for (let at = head.indexOf(" on /"); at !== -1; at = head.indexOf(" on /", at + 1)) {
    const path = decodePath(head.slice(at + " on ".length));
    if (path._tag === "Some" && fsType !== "") found.push({ path: path.value, fsType });
  }
  return found;
};

// The device a path is on; null when it cannot be told.
export type DeviceOf = (path: AbsolutePath) => Effect.Effect<number | null>;

const isMountPoint = (deviceOf: DeviceOf, path: AbsolutePath) =>
  Effect.gen(function* () {
    const own = yield* deviceOf(path);
    const parent = yield* deviceOf(AbsolutePath.make(dirname(path)));
    if (own === null || parent === null) return null;
    return own !== parent;
  });

const pick = (deviceOf: DeviceOf, candidates: ReadonlyArray<Mount>) =>
  Effect.gen(function* () {
    if (candidates.length < 2) return candidates[0] ?? null;
    for (const candidate of candidates) {
      if ((yield* isMountPoint(deviceOf, candidate.path)) === true) return candidate;
    }
    return candidates[0] ?? null;
  });

export const parseMounts = (said: string, deviceOf: DeviceOf) =>
  Effect.forEach(
    said.split("\n").filter((line) => line.trim() !== ""),
    (line) => pick(deviceOf, mountCandidates(line)),
  ).pipe(Effect.map((found) => found.filter((one) => one !== null)));
