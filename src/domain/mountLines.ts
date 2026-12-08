// The mount table as the system prints it: `mount`'s lines on macOS, /proc/self/mounts on Linux,
// and the sealed system volume's firmlinks (domain/medium.ts decides from them).
import { Schema } from "effect";
import type { MountEntry } from "./medium.ts";
import { AbsolutePath } from "./primitives.ts";

// `mount`'s line "<device> on <mount point> (<type>, <option>, …)", every way it can be split
// (a device or mount point may itself hold " on /"), the first " on /" first.
export const mountLineCandidates = (line: string): ReadonlyArray<MountEntry> => {
  const options = / \(([^()]*)\)$/u.exec(line);
  if (options === null) return [];
  const [fsType = "", ...flags] = (options[1] ?? "").split(",").map((one) => one.trim());
  if (fsType === "") return [];
  const head = line.slice(0, options.index);
  const found: Array<MountEntry> = [];
  for (let at = head.indexOf(" on /"); at !== -1; at = head.indexOf(" on /", at + 1)) {
    const path = Schema.decodeUnknownOption(AbsolutePath)(head.slice(at + " on ".length));
    if (path._tag === "Some") {
      found.push({ device: head.slice(0, at), path: path.value, fsType, flags });
    }
  }
  return found;
};

// /proc/self/mounts: "<device> <mount point> <type> <options> 0 0", spaces written \040.
const unescape = (text: string) =>
  text.replaceAll(/\\([0-7]{3})/gu, (_, octal: string) =>
    String.fromCodePoint(Number.parseInt(octal, 8)),
  );

export const procMounts = (said: string): ReadonlyArray<MountEntry> =>
  said.split("\n").flatMap((line) => {
    const [device, path, fsType, options] = line.split(" ");
    if (device === undefined || path === undefined || fsType === undefined) return [];
    const decoded = Schema.decodeUnknownOption(AbsolutePath)(unescape(path));
    return decoded._tag === "Some"
      ? [
          {
            device: unescape(device),
            path: decoded.value,
            fsType,
            flags: (options ?? "").split(","),
          },
        ]
      : [];
  });

// /usr/share/firmlinks: "<path on the system volume>\t<path on the data volume>".
export const firmlinksOf = (said: string): ReadonlyArray<AbsolutePath> =>
  said.split("\n").flatMap((line) => {
    const decoded = Schema.decodeUnknownOption(AbsolutePath)(line.split("\t")[0]?.trim());
    return decoded._tag === "Some" ? [decoded.value] : [];
  });
