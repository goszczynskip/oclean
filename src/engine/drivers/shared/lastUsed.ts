// Spotlight's kMDItemLastUsedDate (set when a file is opened) with its last change; without it, the
// newest of change, access and kMDItemDateAdded. A folder's access time is left out: listing it
// moves it. Null when the machine could not tell; a caller then keeps the file.
import { Effect, Option, Schema } from "effect";
import { type AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import { Host, type PathStat } from "../../host.ts";
import { mdlsValues } from "./mdls.ts";

interface Spotted {
  readonly lastUsed: EpochSeconds | null;
  readonly added: EpochSeconds | null;
}

// Paths per mdls, well within the argument list's limit.
const BATCH = 200;
// mdls -raw prints the attributes in this (alphabetical) order, whatever
// order -name gives them, NUL between values (mdls.ts).
const ATTRIBUTES = ["kMDItemDateAdded", "kMDItemLastUsedDate"] as const;

// "2026-10-12 16:58:08 +0000", as mdls prints a date.
const SpotlightDate = Schema.DateFromString;

export const spotlightDate = (text: string): EpochSeconds | null => {
  if (text === "") return null;
  const decoded = Schema.decodeUnknownOption(SpotlightDate)(text);
  if (Option.isNone(decoded) || Number.isNaN(decoded.value.getTime())) return null;
  return EpochSeconds.make(Math.max(0, Math.floor(decoded.value.getTime() / 1000)));
};

// One batch's raw answer, two values per path; null when it does not add up
// (a path mdls could not find prints nothing).
export const parseSpotted = (
  paths: ReadonlyArray<AbsolutePath>,
  said: string,
): ReadonlyMap<AbsolutePath, Spotted> | null => {
  const values = mdlsValues(said, paths.length * ATTRIBUTES.length);
  if (values === null) return null;
  return new Map(
    paths.map((path, index) => [
      path,
      {
        added: spotlightDate(values[index * 2] ?? ""),
        lastUsed: spotlightDate(values[index * 2 + 1] ?? ""),
      },
    ]),
  );
};

const spotBatch = (paths: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const names = ATTRIBUTES.flatMap((name) => ["-name", name]);
    const argv = ["mdls", "-raw", "-nullMarker", "", ...names, ...paths] as const;
    const said = yield* (yield* Host).run(argv).pipe(Effect.option);
    return Option.isSome(said) ? parseSpotted(paths, said.value) : null;
  });

// Spotlight's dates for every path; null when any batch could not tell.
const spotlightDates = (paths: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const batches = Array.from({ length: Math.ceil(paths.length / BATCH) }, (_, n) =>
      paths.slice(n * BATCH, (n + 1) * BATCH),
    );
    const all = new Map<AbsolutePath, Spotted>();
    for (const batch of batches) {
      const found = yield* spotBatch(batch);
      if (found === null) return null;
      for (const [path, spotted] of found) all.set(path, spotted);
    }
    return all;
  });

// The last time the owner used it (see the top).
export const lastActivity = (stat: PathStat, spotted: Spotted): EpochSeconds => {
  if (spotted.lastUsed !== null) {
    return EpochSeconds.make(Math.max(spotted.lastUsed, stat.modified));
  }
  const accessed = stat.kind === "directory" ? 0 : stat.accessed;
  return EpochSeconds.make(Math.max(stat.modified, accessed, spotted.added ?? 0));
};

// One path's last use; a folder's is also the newest change inside it (a
// bounded look), and null when that cannot be told.
const useOf = (path: AbsolutePath, spotted: Spotted | undefined) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const stat = yield* host.stat(path);
    if (stat === null || spotted === undefined) return null;
    const own = lastActivity(stat, spotted);
    if (stat.kind !== "directory") return own;
    const inside = yield* host.newestChange(path);
    return inside === null ? null : EpochSeconds.make(Math.max(own, inside));
  });

// Each path's last use; a path that cannot be told is left out.
export const lastUses = (paths: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const spotted = yield* spotlightDates(paths);
    if (spotted === null) return new Map<AbsolutePath, EpochSeconds>();
    const uses = yield* Effect.forEach(paths, (path) => useOf(path, spotted.get(path)), {
      concurrency: 16,
    });
    return new Map(
      paths.flatMap((path, index) => {
        const used = uses[index];
        return used === null || used === undefined ? [] : [[path, used] as const];
      }),
    );
  });
