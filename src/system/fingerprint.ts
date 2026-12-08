// Two levels deep: adding, removing or renaming anything at the third level changes a second-level
// folder's mtime, so an install, a build or a new cache folder shows. A repository's packs are one
// level deeper (.git/objects/pack) and included. Deeper changes alone do not show: the size cache
// that reads this also re-measures what it has not measured for a while.
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { type AbsolutePath, Sha256Hex } from "../domain/primitives.ts";

const DEPTH = 2;
const EXTRA = [".git/objects/pack"];

const describe = (relative: string, info: Stats) =>
  `${relative}\t${info.isDirectory() ? "d" : "f"}\t${info.size}\t${Math.floor(info.mtimeMs)}`;

const statOf = (path: string) => lstat(path).catch(() => null);

const namesIn = (path: string) => readdir(path).catch((): Array<string> => []);

// The lines for `relative` and, while not too deep, for what is in it.
const listing = async (
  root: string,
  relative: string,
  depth: number,
): Promise<ReadonlyArray<string>> => {
  const info = await statOf(join(root, relative));
  if (info === null) return [];
  const own = describe(relative, info);
  if (!info.isDirectory() || depth >= DEPTH) return [own];
  const names = (await namesIn(join(root, relative))).toSorted();
  const nested = await Promise.all(
    names.map((name) => listing(root, relative === "" ? name : join(relative, name), depth + 1)),
  );
  return [own, ...nested.flat()];
};

const fingerprintOf = async (root: string) => {
  if ((await statOf(root)) === null) return null;
  const lines = await listing(root, "", 0);
  const extra = await Promise.all(
    EXTRA.map(async (relative) => {
      const info = await statOf(join(root, relative));
      return info === null ? [] : [describe(relative, info)];
    }),
  );
  const hash = createHash("sha256");
  for (const line of [...lines, ...extra.flat()]) hash.update(`${line}\n`);
  return Sha256Hex.make(hash.digest("hex"));
};

export const fingerprint = (path: AbsolutePath) => Effect.promise(() => fingerprintOf(path));
