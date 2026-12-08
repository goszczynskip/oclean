// Past any bound it could not tell (null), and when a folder could not be read or did not answer
// (system/Places.ts notes which, and why). Never follows symlinks, and never goes into a folder of a
// medium no driver works on. `newestFolderChange` reads only
// folders' times: an entry added, removed or renamed changes its folder's time, so a store that only
// adds and removes files is seen whole; a file rewritten in place deep inside is not.
import { join } from "node:path";
import { Effect } from "effect";
import { type AbsolutePath, EpochSeconds } from "../domain/primitives.ts";
import { type FileStat, failed, type PlacesApi } from "../system/Places.ts";

export interface Budget {
  readonly entries: number;
  readonly depth: number;
  readonly timeMs: number;
}

// Past a bound, or a folder that could not be read: it cannot tell.
class CannotTell extends Error {}

const statOf = async (places: PlacesApi, path: string) => {
  const found = await places.tryStat(path);
  if (failed(found)) throw new CannotTell();
  return found;
};

const namesOf = async (places: PlacesApi, path: string) => {
  const found = await places.tryList(path);
  if (failed(found)) throw new CannotTell();
  return found;
};

interface Walk {
  readonly places: PlacesApi;
  readonly budget: Budget;
  readonly deadline: number;
  // The time of an entry that counts: its content's (mtime), or that and its status's (ctime).
  readonly timeOf: (stats: FileStat) => number;
  seen: number;
}

// Law C3: a content time is never later than the status time. Writing a file, or stamping it
// with utimes, sets its ctime to now; an mtime past it was stamped, not written: Endel stamps its
// cache with 2037 as an expiry (owner report 2026-12-05, run 1 steps 153 and 161), so its
// container of 2024 looked changed after every measurement. Such a file last changed at its ctime.
const contentTime = (stats: FileStat) => Math.min(stats.mtimeMs, stats.ctimeMs);
// A move, a rename, new permissions or attributes change only the status time (ctime).
const contentOrStatusTime = (stats: FileStat) => Math.max(contentTime(stats), stats.ctimeMs);

const visit = async (walk: Walk, path: string, depth: number): Promise<number> => {
  walk.seen += 1;
  if (walk.seen > walk.budget.entries || performance.now() > walk.deadline) throw new CannotTell();
  const stats = await statOf(walk.places, path);
  if (stats.kind !== "directory" || depth >= walk.budget.depth) return walk.timeOf(stats);
  let newest = walk.timeOf(stats);
  for (const { name } of await namesOf(walk.places, path)) {
    const inside = join(path, name);
    if (walk.places.enters(inside)) {
      newest = Math.max(newest, await visit(walk, inside, depth + 1));
    }
  }
  return newest;
};

const newestBy = (
  places: PlacesApi,
  path: AbsolutePath,
  budget: Budget,
  timeOf: (stats: FileStat) => number,
) =>
  Effect.promise(async (): Promise<EpochSeconds | null> => {
    const deadline = performance.now() + budget.timeMs;
    const walk: Walk = { places, budget, deadline, timeOf, seen: 0 };
    try {
      return EpochSeconds.make(Math.floor((await visit(walk, path, 0)) / 1000));
    } catch {
      return null;
    }
  });

export const newestChange = (places: PlacesApi, path: AbsolutePath, budget: Budget) =>
  newestBy(places, path, budget, contentTime);

// Law C1 (tests/host-changed-since.test.ts): the newest content or status change at or below the
// path, so an item moved into a folder counts as changed when it was moved.
export const newestChangeOrMove = (places: PlacesApi, path: AbsolutePath, budget: Budget) =>
  newestBy(places, path, budget, contentOrStatusTime);

interface FolderWalk {
  readonly places: PlacesApi;
  readonly budget: Budget;
  readonly deadline: number;
  read: number;
}

const visitFolder = async (walk: FolderWalk, path: string, depth: number): Promise<number> => {
  const stats = await statOf(walk.places, path);
  if (stats.kind !== "directory") return contentTime(stats);
  let newest = contentTime(stats);
  if (depth >= walk.budget.depth) return newest;
  for (const entry of await namesOf(walk.places, path)) {
    walk.read += 1;
    if (walk.read > walk.budget.entries || performance.now() > walk.deadline) {
      throw new CannotTell();
    }
    const inside = join(path, entry.name);
    if (entry.folder && walk.places.enters(inside)) {
      newest = Math.max(newest, await visitFolder(walk, inside, depth + 1));
    }
  }
  return newest;
};

export const newestFolderChange = (places: PlacesApi, path: AbsolutePath, budget: Budget) =>
  Effect.promise(async (): Promise<EpochSeconds | null> => {
    const deadline = performance.now() + budget.timeMs;
    const walk: FolderWalk = { places, budget, deadline, read: 0 };
    try {
      return EpochSeconds.make(Math.floor((await visitFolder(walk, path, 0)) / 1000));
    } catch {
      return null;
    }
  });
