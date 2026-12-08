// Starting the CLI costs most of a second, extracting an icon a few milliseconds: the bundles not
// remembered yet go to it in one call (a chunk at a time), and an answer is remembered for the
// plugin's life while its bundle stays unchanged, so a panel opened again starts no CLI.
import { stat } from "node:fs/promises";
import { Effect } from "effect";
import type { AppIconsJson } from "../../../src/contract/config.ts";
import type { AppIcons } from "../rpc.ts";

// Bundle paths per CLI call: a command line stays well under the system's limit.
const PER_CALL = 200;

// When the bundle last changed; null when it is not there.
const changedAt = (path: string) =>
  Effect.promise(() =>
    stat(path).then(
      (found) => found.mtimeMs,
      () => null,
    ),
  );

const chunks = <A>(all: ReadonlyArray<A>, size: number) =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, at) =>
    all.slice(at * size, (at + 1) * size),
  );

interface Known {
  readonly at: number;
  readonly png: string | null;
}

export const appIcons = <E>(
  ask: (paths: ReadonlyArray<string>) => Effect.Effect<AppIconsJson, E>,
) => {
  const known = new Map<string, Known>();
  const learn = (paths: ReadonlyArray<{ readonly path: string; readonly at: number }>) =>
    Effect.forEach(chunks(paths, PER_CALL), (chunk) =>
      Effect.map(ask(chunk.map((one) => one.path)), (answer) => {
        const pngs = new Map(answer.icons.map((one) => [one.bundlePath, one.png]));
        for (const { path, at } of chunk) known.set(path, { at, png: pngs.get(path) ?? null });
      }),
    );
  return (paths: ReadonlyArray<string>): Effect.Effect<AppIcons, E> =>
    Effect.gen(function* () {
      const present = (yield* Effect.forEach(
        [...new Set(paths)],
        (path) => Effect.map(changedAt(path), (at) => (at === null ? [] : [{ path, at }])),
        { concurrency: 16 },
      )).flat();
      yield* learn(present.filter(({ path, at }) => known.get(path)?.at !== at));
      return present.map(({ path }) => ({ bundlePath: path, png: known.get(path)?.png ?? null }));
    });
};
