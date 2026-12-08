// "Empty from Trash what this run put there" (owner decision 2026-12-05): what a run's steps moved
// to the Trash may be emptied from it, those items only and never the rest of the Trash; it
// deletes for good, so it is refused unless confirmed. An item the owner took back or emptied
// already is not there: it is counted gone, nothing else is touched.
// Laws: tests/disposal.test.ts (T3, T4)
import { Effect } from "effect";
import { isAtOrUnder } from "../domain/paths.ts";
import { AbsolutePath, type RunId } from "../domain/primitives.ts";
import { Refused } from "../errors.ts";
import { Host } from "../engine/host.ts";
import { Store } from "../store/Store.ts";
import { nowSeconds } from "../system/clock.ts";
import { Place } from "../system/Place.ts";

export interface RunTrash {
  // What the run put in the Trash and is there still.
  readonly items: number;
  // What they hold; null when it could not tell.
  readonly bytes: number | null;
}

export interface Emptied {
  readonly emptied: number;
  // Not in the Trash any more: taken back, or emptied by the owner.
  readonly gone: number;
  // Each one it could not delete, with why.
  readonly kept: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
}

// The Trash folders a recorded item may be in: the home's (a confined program's own), and a
// volume's.
const inATrash = (trashed: AbsolutePath, home: AbsolutePath, own: AbsolutePath | null) =>
  isAtOrUnder(trashed, own ?? AbsolutePath.make(`${home}/.Trash`)) ||
  /^\/Volumes\/[^/]+\/\.Trashes\/\d+\//.test(trashed);

// The run's items still in the Trash, each where the Trash put it.
const stillThere = (runId: RunId) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const place = yield* Place;
    const recorded = yield* (yield* Store).runTrashed(runId);
    const trashed = recorded.filter((one) => inATrash(one.trashed, place.home, place.trash));
    const there = yield* Effect.forEach(trashed, (one) => host.exists(one.trashed));
    return {
      there: trashed.filter((_, at) => there[at] === true),
      gone: recorded.filter((one) => !trashed.includes(one) || !there[trashed.indexOf(one)]),
    };
  });

export const runTrash = (runId: RunId) =>
  Effect.gen(function* () {
    const { there } = yield* stillThere(runId);
    const bytes =
      there.length === 0 ? 0 : yield* (yield* Host).allocated(there.map((one) => one.trashed));
    return { items: there.length, bytes } satisfies RunTrash;
  });

export const emptyRunTrash = (runId: RunId, confirmed: boolean) =>
  Effect.gen(function* () {
    if (!confirmed) {
      return yield* new Refused({
        message: `emptying r${runId}'s items from the Trash deletes them for good: pass --confirm`,
      });
    }
    const { there, gone } = yield* stillThere(runId);
    const outcome = yield* (yield* Host).remove(there.map((one) => one.trashed));
    const store = yield* Store;
    const at = yield* nowSeconds;
    const done = [...outcome.moved, ...outcome.gone];
    yield* store.markEmptied(runId, [...done, ...gone.map((one) => one.trashed)], at);
    return {
      emptied: outcome.moved.length,
      gone: gone.length + outcome.gone.length,
      kept: outcome.kept,
    } satisfies Emptied;
  });
