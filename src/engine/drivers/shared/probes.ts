// Null when the machine could not tell, never a guess: a caller proposes nothing that depends on it.
import { basename, join } from "node:path";
import { Effect, Option } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import { Host } from "../../host.ts";
import { expandTilde } from "../../../domain/config.ts";
import { selectsForDeletion } from "../../../domain/pathPattern.ts";
import { pathOf } from "../../walker.ts";

const isGlob = (segment: string) => /[*?[{]/.test(segment);

// The names in `dir` a glob segment matches, as paths.
const matching = (dir: string, segment: string) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(AbsolutePath.make(dir));
    return names.filter((name) => selectsForDeletion(name, segment)).map((name) => join(dir, name));
  });

// Everything a pattern of the rule data names on this machine: literal parts
// are joined, a glob segment lists its folder (one level, no hidden names).
export const expandPattern = (pattern: string, home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const segments = expandTilde(pattern, home)
      .split("/")
      .filter((part) => part !== "");
    let found: ReadonlyArray<string> = ["/"];
    for (const segment of segments) {
      if (!isGlob(segment)) {
        found = found.map((dir) => join(dir, segment));
        continue;
      }
      const listed = yield* Effect.forEach(found, (dir) => matching(dir, segment));
      found = listed.flat();
    }
    const there = yield* Effect.forEach(found, (path) =>
      host.exists(AbsolutePath.make(path)).pipe(Effect.map((yes) => (yes ? [path] : []))),
    );
    return there.flat().map((path) => AbsolutePath.make(path));
  });

// The executable names of `ps -axo comm=` lines, lower case.
const processNames = (output: string): ReadonlySet<string> =>
  new Set(
    output
      .split("\n")
      .map((line) => basename(line.trim()).toLowerCase())
      .filter((name) => name !== ""),
  );

// The names of the processes running now; null when ps could not tell.
export const runningNames = Effect.gen(function* () {
  const said = yield* (yield* Host).run(["ps", "-axo", "comm="]).pipe(Effect.option);
  return Option.isSome(said) ? processNames(said.value) : null;
});

// The running process a tool's folder belongs to, by name: "opencode" for
// opencode-cli, "node" for node. A guess by name, which keeps a folder rather
// than lose one in use.
export const runningAs = (running: ReadonlySet<string>, folder: string): string | null => {
  const name = folder.toLowerCase();
  return (
    [...running].find(
      (process) =>
        process === name || process.startsWith(`${name}-`) || process.startsWith(`${name} `),
    ) ?? null
  );
};

// The entries directly inside `dir` that changed more than `minutes` ago, as
// find says; null when find could not tell (a folder it may not read).
export const idleEntries = (dir: AbsolutePath, minutes: number) =>
  Effect.gen(function* () {
    const argv = ["find", dir, "-mindepth", "1", "-maxdepth", "1", "-mmin", `+${minutes}`] as const;
    const said = yield* (yield* Host).run(argv).pipe(Effect.option);
    if (Option.isNone(said)) return null;
    const lines = said.value.split("\n").filter((line) => line !== "");
    return new Set(lines.flatMap((line) => Option.toArray(pathOf(line))));
  });

// Where a path leads through symlinks; the path itself when that cannot be told.
export const realOf = (path: AbsolutePath) =>
  Effect.gen(function* () {
    return (yield* (yield* Host).realPath(path)) ?? path;
  });

// Where a symbolic link leads (through every link); null when the path is no
// link, or is not there.
export const linkTarget = (path: AbsolutePath) =>
  Effect.gen(function* () {
    const real = yield* (yield* Host).realPath(path);
    return real === null || real === path ? null : real;
  });

// A small text file's contents; null when it cannot be read.
export const readText = (path: AbsolutePath) =>
  Effect.gen(function* () {
    return yield* (yield* Host).readText(path);
  });

// The first line of what a tool prints, if it names an absolute path.
export const pathFromTool = (argv: readonly [string, ...Array<string>]) =>
  Effect.gen(function* () {
    const said = yield* (yield* Host).run(argv).pipe(Effect.option);
    if (Option.isNone(said)) return null;
    return Option.getOrNull(pathOf(said.value.trim().split("\n")[0]?.trim() ?? ""));
  });
