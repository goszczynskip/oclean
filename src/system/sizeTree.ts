// One `du -x -k -d <depth>` over the folder (never crossing into another filesystem, such as
// CoreDevice's DeviceFS), so what is inside is read once. Zero when `du` cannot tell; what it could
// read when some files inside cannot be read.
import { isAbsolute, relative } from "node:path";
import { Effect } from "effect";
import { type AbsolutePath, Bytes } from "../domain/primitives.ts";
import { execOutput, type Limits } from "./exec.ts";

export interface TreeSize {
  readonly gross: Bytes;
  // Each folder asked for, by path.
  readonly inner: ReadonlyMap<AbsolutePath, Bytes>;
}

// Deeper than this, `du` would print too many folders to be worth it.
const MAX_DEPTH = 4;

// A cold disk can take minutes over a large folder.
const sizing: Limits = { timeoutMs: 15 * 60_000, maxOutputBytes: 64 * 1024 * 1024 };

// How deep `path` is below `root`; null when it is not below it.
export const depthBelow = (root: string, path: string): number | null => {
  const rel = relative(root, path);
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return null;
  return rel.split("/").length;
};

// `du -k` lines: kilobytes, a tab, the path.
export const parseDu = (out: string): ReadonlyMap<string, Bytes> =>
  new Map(
    out.split("\n").flatMap((line) => {
      const tab = line.indexOf("\t");
      if (tab === -1) return [];
      const kilobytes = Math.trunc(Number(line.slice(0, tab)));
      return Number.isFinite(kilobytes)
        ? [[line.slice(tab + 1), Bytes.make(kilobytes * 1024)]]
        : [];
    }),
  );

// What `du` printed, also when some file inside could not be read (it exits 1
// after sizing the rest): a lower bound then, which is better than nothing.
const du = (root: AbsolutePath, depth: number) =>
  execOutput("du", ["-k", "-x", "-d", String(depth), root], sizing).pipe(
    Effect.map(({ stdout }) => parseDu(stdout)),
    Effect.orElseSucceed((): ReadonlyMap<string, Bytes> => new Map()),
  );

const zero = Bytes.make(0);

export const sizeTree = (root: AbsolutePath, inner: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const depths = inner.map((path) => ({ path, depth: depthBelow(root, path) }));
    const near = depths.filter(({ depth }) => depth !== null && depth <= MAX_DEPTH);
    const deepest = Math.max(0, ...near.map(({ depth }) => depth ?? 0));
    const listed = yield* du(root, deepest);
    const sizes = new Map(near.map(({ path }) => [path, listed.get(path) ?? zero]));
    const apart = depths.filter(({ path }) => !sizes.has(path)).map(({ path }) => path);
    const alone = yield* Effect.forEach(apart, (path) =>
      du(path, 0).pipe(Effect.map((one) => [path, one.get(path) ?? zero] as const)),
    );
    return {
      gross: listed.get(root) ?? zero,
      inner: new Map([...sizes, ...alone]),
    } satisfies TreeSize;
  });
