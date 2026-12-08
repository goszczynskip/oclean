// Two levels deep: adding, removing or renaming anything at the third level changes a second-level
// folder's mtime, so an install, a build or a new cache folder shows. A repository's packs are one
// level deeper (.git/objects/pack) and included. Deeper changes alone do not show: the size cache
// that reads this also re-measures what it has not measured for a while.
// What cannot be read (system/Places.ts notes it) is left out; a mount of a medium no walk goes
// into is never read.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Effect } from "effect";
import { type AbsolutePath, Sha256Hex } from "../domain/primitives.ts";
import type { FileStat, PlacesApi } from "./Places.ts";

const DEPTH = 2;
const EXTRA = [".git/objects/pack"];

const describe = (relative: string, info: FileStat) =>
  `${relative}\t${info.kind === "directory" ? "d" : "f"}\t${info.size}\t${Math.floor(info.mtimeMs)}`;

// The lines for `relative` and, while not too deep, for what is in it.
const listing = async (
  places: PlacesApi,
  root: string,
  relative: string,
  depth: number,
): Promise<ReadonlyArray<string>> => {
  const path = join(root, relative);
  if (!places.enters(path)) return [];
  const info = await places.stat(path);
  if (info === null) return [];
  const own = describe(relative, info);
  if (info.kind !== "directory" || depth >= DEPTH) return [own];
  const names = ((await places.list(path)) ?? []).map((entry) => entry.name).toSorted();
  const nested = await Promise.all(
    names.map((name) =>
      listing(places, root, relative === "" ? name : join(relative, name), depth + 1),
    ),
  );
  return [own, ...nested.flat()];
};

const fingerprintOf = async (places: PlacesApi, root: string) => {
  if ((await places.stat(root)) === null) return null;
  const lines = await listing(places, root, "", 0);
  const extra = await Promise.all(
    EXTRA.map(async (relative) => {
      const info = await places.stat(join(root, relative));
      return info === null ? [] : [describe(relative, info)];
    }),
  );
  const hash = createHash("sha256");
  for (const line of [...lines, ...extra.flat()]) hash.update(`${line}\n`);
  return Sha256Hex.make(hash.digest("hex"));
};

export const fingerprint = (places: PlacesApi, path: AbsolutePath) =>
  Effect.promise(() => fingerprintOf(places, path));
