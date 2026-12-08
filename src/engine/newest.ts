// Past any bound it could not tell (null). Never follows symlinks. `newestFolderChange` reads only
// folders' times: an entry added, removed or renamed changes its folder's time, so a store that only
// adds and removes files is seen whole; a file rewritten in place deep inside is not.
import type { Stats } from "node:fs";
import { lstat, opendir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { type AbsolutePath, EpochSeconds } from "../domain/primitives.ts";

export interface Budget {
  readonly entries: number;
  readonly depth: number;
  readonly timeMs: number;
}

class OverBudget extends Error {}

interface Walk {
  readonly budget: Budget;
  readonly deadline: number;
  // The time of an entry that counts: its content's (mtime), or that and its status's (ctime).
  readonly timeOf: (stats: Stats) => number;
  seen: number;
}

// Law C3: a content time is never later than the status time. Writing a file, or stamping it
// with utimes, sets its ctime to now; an mtime past it was stamped, not written: Endel stamps its
// cache with 2037 as an expiry (owner report 2026-12-05, run 1 steps 153 and 161), so its
// container of 2024 looked changed after every measurement. Such a file last changed at its ctime.
const contentTime = (stats: Stats) => Math.min(stats.mtimeMs, stats.ctimeMs);
// A move, a rename, new permissions or attributes change only the status time (ctime).
const contentOrStatusTime = (stats: Stats) => Math.max(contentTime(stats), stats.ctimeMs);

const visit = async (walk: Walk, path: string, depth: number): Promise<number> => {
  walk.seen += 1;
  if (walk.seen > walk.budget.entries || performance.now() > walk.deadline) throw new OverBudget();
  const stats = await lstat(path);
  if (!stats.isDirectory() || depth >= walk.budget.depth) return walk.timeOf(stats);
  const names = await readdir(path);
  let newest = walk.timeOf(stats);
  for (const name of names) {
    newest = Math.max(newest, await visit(walk, join(path, name), depth + 1));
  }
  return newest;
};

const newestBy = (path: AbsolutePath, budget: Budget, timeOf: (stats: Stats) => number) =>
  Effect.promise(async (): Promise<EpochSeconds | null> => {
    const walk: Walk = { budget, deadline: performance.now() + budget.timeMs, timeOf, seen: 0 };
    try {
      return EpochSeconds.make(Math.floor((await visit(walk, path, 0)) / 1000));
    } catch {
      return null;
    }
  });

export const newestChange = (path: AbsolutePath, budget: Budget) =>
  newestBy(path, budget, contentTime);

// Law C1 (tests/host-changed-since.test.ts): the newest content or status change at or below the
// path, so an item moved into a folder counts as changed when it was moved.
export const newestChangeOrMove = (path: AbsolutePath, budget: Budget) =>
  newestBy(path, budget, contentOrStatusTime);

interface FolderWalk {
  readonly budget: Budget;
  readonly deadline: number;
  read: number;
}

const visitFolder = async (walk: FolderWalk, path: string, depth: number): Promise<number> => {
  const stats = await lstat(path);
  if (!stats.isDirectory()) return contentTime(stats);
  let newest = contentTime(stats);
  if (depth >= walk.budget.depth) return newest;
  for await (const entry of await opendir(path)) {
    walk.read += 1;
    if (walk.read > walk.budget.entries || performance.now() > walk.deadline) {
      throw new OverBudget();
    }
    if (entry.isDirectory()) {
      newest = Math.max(newest, await visitFolder(walk, join(path, entry.name), depth + 1));
    }
  }
  return newest;
};

export const newestFolderChange = (path: AbsolutePath, budget: Budget) =>
  Effect.promise(async (): Promise<EpochSeconds | null> => {
    const walk: FolderWalk = { budget, deadline: performance.now() + budget.timeMs, read: 0 };
    try {
      return EpochSeconds.make(Math.floor((await visitFolder(walk, path, 0)) / 1000));
    } catch {
      return null;
    }
  });
