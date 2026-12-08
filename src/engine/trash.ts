// A path already gone (another step or the tool removed it first: `brew cleanup` empties its
// downloads, npm rotates its logs) is not a failure; one the Trash refuses does not fail the others.
import { Effect } from "effect";
import type { AbsolutePath } from "../domain/primitives.ts";
import type { CommandFailed } from "../errors.ts";
import type { TrashedPath } from "../domain/outcome.ts";

export interface Kept {
  readonly path: AbsolutePath;
  readonly reason: string;
}

// Where the Trash put a path it moved (a name taken already gets a number there).
export type Into = TrashedPath;
export { intoOf } from "../system/folderTrash.ts";

export interface TrashOutcome {
  readonly moved: ReadonlyArray<AbsolutePath>;
  readonly gone: ReadonlyArray<AbsolutePath>;
  readonly kept: ReadonlyArray<Kept>;
  // Where each moved path went, as far as the Trash said; none for a deletion.
  readonly into: ReadonlyArray<Into>;
}

export const nothingTrashed: TrashOutcome = { moved: [], gone: [], kept: [], into: [] };

export interface TrashTools {
  // Moves every path given, saying where each went as far as it can tell, or fails (the Trash may
  // have moved some first).
  readonly move: (
    paths: ReadonlyArray<AbsolutePath>,
  ) => Effect.Effect<ReadonlyArray<Into>, CommandFailed>;
  readonly exists: (path: AbsolutePath) => Effect.Effect<boolean>;
}

const BATCH = 200;

const REASON_LIMIT = 200;

// The tool's last words, short enough to show.
const reasonOf = (error: CommandFailed) => {
  const lines = error.message.split("\n").filter((line) => line.trim() !== "");
  const last = lines.at(-1)?.trim() ?? "the Trash refused it";
  return last.length > REASON_LIMIT ? `${last.slice(0, REASON_LIMIT)}…` : last;
};

const join = (a: TrashOutcome, b: TrashOutcome): TrashOutcome => ({
  moved: [...a.moved, ...b.moved],
  gone: [...a.gone, ...b.gone],
  kept: [...a.kept, ...b.kept],
  into: [...a.into, ...b.into],
});

// One path after a batch failed: moved by that batch, gone, or tried alone.
const settleOne = (tools: TrashTools, path: AbsolutePath) =>
  Effect.gen(function* () {
    if (!(yield* tools.exists(path))) return { ...nothingTrashed, moved: [path] };
    return yield* tools.move([path]).pipe(
      Effect.map((into): TrashOutcome => ({ ...nothingTrashed, moved: [path], into })),
      Effect.catch((error) =>
        tools
          .exists(path)
          .pipe(
            Effect.map((still): TrashOutcome =>
              still
                ? { ...nothingTrashed, kept: [{ path, reason: reasonOf(error) }] }
                : { ...nothingTrashed, gone: [path] },
            ),
          ),
      ),
    );
  });

const joined = (each: ReadonlyArray<TrashOutcome>) =>
  each.reduce((all, one) => join(all, one), nothingTrashed);

// After a batch failed: each path on its own.
const settleEach = (tools: TrashTools, paths: ReadonlyArray<AbsolutePath>) =>
  Effect.forEach(paths, (path) => settleOne(tools, path)).pipe(Effect.map(joined));

const batch = (tools: TrashTools, paths: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const there = yield* Effect.forEach(paths, (path) => tools.exists(path));
    const present = paths.filter((_, index) => there[index] === true);
    const gone = paths.filter((_, index) => there[index] !== true);
    if (present.length === 0) return { ...nothingTrashed, gone };
    const moved = yield* tools.move(present).pipe(
      Effect.map((into): TrashOutcome => ({ ...nothingTrashed, moved: present, into })),
      Effect.catch(() => settleEach(tools, present)),
    );
    return join({ ...nothingTrashed, gone }, moved);
  });

export const trashEach = (tools: TrashTools) => (paths: ReadonlyArray<AbsolutePath>) => {
  const batches: Array<ReadonlyArray<AbsolutePath>> = [];
  for (let start = 0; start < paths.length; start += BATCH) {
    batches.push(paths.slice(start, start + BATCH));
  }
  return Effect.forEach(batches, (one) => batch(tools, one)).pipe(Effect.map(joined));
};

// What a step says of its Trash: how many were gone already, how many kept
// and why (each distinct reason once).
export const trashNote = (outcome: TrashOutcome): string | null => {
  const said: Array<string> = [];
  if (outcome.gone.length > 0) said.push(`${outcome.gone.length} already gone`);
  if (outcome.kept.length > 0) {
    const reasons = [...new Set(outcome.kept.map((one) => one.reason))];
    said.push(`${outcome.kept.length} kept: ${reasons.join("; ")}`);
  }
  return said.length === 0 ? null : said.join("; ");
};

// Every path the Trash refused, and nothing moved or gone: the step failed.
export const trashFailed = (outcome: TrashOutcome) =>
  outcome.kept.length > 0 && outcome.moved.length === 0 && outcome.gone.length === 0;
