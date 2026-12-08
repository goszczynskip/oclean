// `du -k -x -d <depth>` over each outermost path, at most WALKS at once; Apple's `du` never
// materializes dataless (cloud) files. A group whose root holds many asked paths (the home the
// residual claims), or deeper than MAX_DEPTH, is walked per child folder, so an unchanged or
// unreadable folder does not make the whole home be walked again, and nothing is walked twice.
// The size cache keeps complete walks with the root's fingerprint (system/fingerprint.ts), reused
// while it matches and is younger than SIZE_CACHE_DAYS.
import { lstat, opendir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Semaphore } from "effect";
import { isAtOrUnder, overlaps } from "../domain/paths.ts";
import type { CachedSize } from "../domain/measure.ts";
import {
  type AbsolutePath,
  type Bytes,
  DAY_SECONDS,
  type EpochSeconds,
} from "../domain/primitives.ts";
import { execOutput, type Limits } from "../system/exec.ts";
import { fingerprint } from "../system/fingerprint.ts";
import { depthBelow, parseDu } from "../system/sizeTree.ts";
import { type Largest, type Sized, Walker } from "./walker.ts";

const sizing: Limits = { timeoutMs: 15 * 60_000, maxOutputBytes: 64 * 1024 * 1024 };
// A group whose root holds this many of the paths asked is walked per child.
const SPLIT_AT = 16;
// A stat block is 512 bytes, whatever the file system's block size.
const BLOCK = 512;
const MAX_DEPTH = 4;
const WALKS = 4;
const SIZE_CACHE_DAYS = 3;

// Where sizes are kept between surveys (the store's size_cache table).
export interface SizeCacheApi {
  readonly known: Effect.Effect<ReadonlyMap<AbsolutePath, CachedSize>>;
  readonly record: (sizes: ReadonlyArray<CachedSize>) => Effect.Effect<void>;
}

const errorCode = (cause: unknown) =>
  typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : "unknown";

const canOpen = async (path: AbsolutePath): Promise<Sized | null> => {
  try {
    const dir = await opendir(path);
    await dir.close();
    return null;
  } catch (cause) {
    return { _tag: "Unreadable", reason: errorCode(cause) };
  }
};

// What the path is before walking it; null when it can be walked.
const probe = (path: AbsolutePath, device: number) =>
  Effect.promise(async (): Promise<Sized | null> => {
    try {
      const stats = await lstat(path);
      if (stats.dev !== device) return { _tag: "OtherDevice" };
      return stats.isDirectory() ? await canOpen(path) : null;
    } catch (cause) {
      return errorCode(cause) === "ENOENT"
        ? { _tag: "Missing" }
        : { _tag: "Unreadable", reason: errorCode(cause) };
    }
  });

// `partial`: the roots of the `du` walks that could not read everything; a
// size is a lower bound only at or above one of them, or inside one.
interface Walked {
  readonly sizes: ReadonlyMap<string, Bytes>;
  readonly partial: ReadonlyArray<string>;
}

const du = (root: AbsolutePath, depth: number): Effect.Effect<Walked> =>
  execOutput("du", ["-k", "-x", "-d", String(depth), root], sizing).pipe(
    Effect.map(({ stdout, complete }) => ({
      sizes: parseDu(stdout),
      partial: complete ? [] : [root],
    })),
    Effect.orElseSucceed(() => ({ sizes: new Map<string, Bytes>(), partial: [root] })),
  );

// The outermost paths, each with every path nested in it.
const inside = (root: AbsolutePath, path: AbsolutePath) => depthBelow(root, path) !== null;

export const groups = (paths: ReadonlyArray<AbsolutePath>) => {
  const sorted = [...new Set(paths)].toSorted();
  const outer = sorted.filter(
    (path) => !sorted.some((other) => other !== path && inside(other, path)),
  );
  return outer.map((root) => ({ root, inner: sorted.filter((path) => inside(root, path)) }));
};

interface Context {
  readonly device: number;
  readonly cache: SizeCacheApi;
  // The kept sizes by the fingerprint they were walked with.
  readonly known: ReadonlyMap<string, ReadonlyArray<CachedSize>>;
  // At most WALKS `du` at once, however deep the walk is split.
  readonly walking: Semaphore.Semaphore;
  readonly now: EpochSeconds;
  // Every walk of this process, by root: `largest` reads them.
  readonly walks: Map<AbsolutePath, { readonly depth: number; readonly walked: Walked }>;
}

const measured = (bytes: Bytes, complete: boolean): Sized => ({
  _tag: "Measured",
  bytes,
  complete,
});

// Whether the walk sized `path` whole: no partial walk inside it or around it.
const completeAt = (walked: Walked, path: string) =>
  !walked.partial.some((root) => overlaps(root, path));

// The kept walk of `root` with this fingerprint, if it is young and has every
// path asked.
const fromCache = (context: Context, print: string | null, paths: ReadonlyArray<AbsolutePath>) => {
  if (print === null) return null;
  const oldest = context.now - SIZE_CACHE_DAYS * DAY_SECONDS;
  const [root] = paths;
  const rows = (context.known.get(print) ?? []).filter(
    (one) => root !== undefined && isAtOrUnder(one.path, root) && one.measuredAt > oldest,
  );
  const sizes = new Map<string, Bytes>(rows.map((one) => [one.path, one.bytes]));
  return paths.every((path) => sizes.has(path)) ? { sizes, partial: [] } : null;
};

const deepestOf = (root: AbsolutePath, inner: ReadonlyArray<AbsolutePath>) =>
  Math.max(0, ...inner.map((path) => depthBelow(root, path) ?? 0));

// One `du` of the root, or its kept walk; a complete walk is kept.
const walkLeaf = (
  context: Context,
  root: AbsolutePath,
  inner: ReadonlyArray<AbsolutePath>,
  depth: number,
) =>
  Effect.gen(function* () {
    const paths = [root, ...inner.filter((path) => path !== root)];
    const print = yield* fingerprint(root);
    const cached = fromCache(context, print, paths);
    if (cached !== null) return cached;
    const deepest = Math.max(depth, deepestOf(root, inner));
    const walked = yield* context.walking.withPermits(1)(du(root, deepest));
    if (
      print !== null &&
      walked.partial.length === 0 &&
      paths.every((path) => walked.sizes.has(path))
    ) {
      const rows = [...walked.sizes].map(([path, bytes]) => ({
        path: path as AbsolutePath,
        fingerprint: print,
        bytes,
        measuredAt: context.now,
      }));
      yield* context.cache.record(rows);
    }
    return walked;
  });

interface Entry {
  readonly path: AbsolutePath;
  readonly folder: boolean;
  readonly bytes: number;
  readonly device: number;
}

const entriesOf = (root: AbsolutePath) =>
  Effect.promise(async () => {
    const names = await readdir(root).catch(() => null);
    if (names === null) return null;
    const found = await Promise.all(
      names.map(async (name): Promise<Entry | null> => {
        const path = join(root, name) as AbsolutePath;
        const stats = await lstat(path).catch(() => null);
        if (stats === null) return null;
        const bytes = stats.blocks * BLOCK;
        return { path, folder: stats.isDirectory(), bytes, device: stats.dev };
      }),
    );
    const own = await lstat(root)
      .then((stats) => stats.blocks * BLOCK)
      .catch(() => 0);
    return { own, entries: found.flatMap((one) => (one === null ? [] : [one])) };
  });

// The root per child folder (see the top): its size is its own block, its
// files' and its children's (those on this device), each child walked alone.
const walkSplit = (
  context: Context,
  root: AbsolutePath,
  inner: ReadonlyArray<AbsolutePath>,
  depth: number,
): Effect.Effect<Walked> =>
  Effect.gen(function* () {
    const listed = yield* entriesOf(root);
    if (listed === null) return yield* walkLeaf(context, root, inner, depth);
    const local = listed.entries.filter((entry) => entry.device === context.device);
    const files = local.filter((entry) => !entry.folder);
    const folders = local.filter((entry) => entry.folder).map((entry) => entry.path);
    const walks = yield* Effect.forEach(
      folders,
      (child) =>
        walkTree(
          context,
          child,
          inner.filter((path) => isAtOrUnder(path, child)),
          depth - 1,
        ),
      { concurrency: WALKS },
    );
    const sizes = new Map<string, Bytes>(walks.flatMap((walked) => [...walked.sizes]));
    const children = folders.reduce((total, child) => total + (sizes.get(child) ?? 0), 0);
    const own = listed.own + files.reduce((total, file) => total + file.bytes, 0);
    sizes.set(root, (own + children) as Bytes);
    return { sizes, partial: walks.flatMap((walked) => walked.partial) };
  });

const walkTree = (
  context: Context,
  root: AbsolutePath,
  inner: ReadonlyArray<AbsolutePath>,
  depth: number,
): Effect.Effect<Walked> => {
  const below = inner.filter((path) => path !== root);
  return below.length >= SPLIT_AT || deepestOf(root, below) > MAX_DEPTH
    ? walkSplit(context, root, below, depth)
    : walkLeaf(context, root, below, depth);
};

const walkGroup = (context: Context, root: AbsolutePath, inner: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const paths = [root, ...inner.filter((path) => path !== root)];
    const depth = Math.min(MAX_DEPTH, deepestOf(root, inner));
    const walked = yield* walkTree(context, root, inner, depth);
    context.walks.set(root, { depth, walked });
    return paths.flatMap((path) => {
      const bytes = walked.sizes.get(path);
      return bytes === undefined
        ? []
        : [[path, measured(bytes, completeAt(walked, path))] as const];
    });
  });

const sizeAll = (context: Context, paths: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const probed = yield* Effect.forEach(paths, (path) =>
      probe(path, context.device).pipe(Effect.map((sized) => ({ path, sized }))),
    );
    const settled = probed.flatMap(({ path, sized }) =>
      sized === null ? [] : [[path, sized] as const],
    );
    const walkable = probed.flatMap(({ path, sized }) => (sized === null ? [path] : []));
    const walked = yield* Effect.forEach(
      groups(walkable),
      ({ root, inner }) => walkGroup(context, root, inner),
      { concurrency: "unbounded" },
    );
    // A path `du -x` did not print sits behind a mount inside its group.
    const found = new Map(walked.flat());
    const behind = walkable.filter((path) => !found.has(path));
    const alone = yield* Effect.forEach(behind, (path) => walkGroup(context, path, []), {
      concurrency: "unbounded",
    });
    return new Map<AbsolutePath, Sized>([...settled, ...found, ...alone.flat()]);
  });

// The biggest folders below `root`, from this process's walk of it when that
// went deep enough.
const largest = (context: Context, root: AbsolutePath, depth: number, limit: number) =>
  Effect.gen(function* () {
    const earlier = context.walks.get(root);
    const walked =
      earlier !== undefined && earlier.depth >= depth ? earlier.walked : yield* du(root, depth);
    return [...walked.sizes]
      .filter(([path]) => path !== root && (depthBelow(root, path) ?? depth + 1) <= depth)
      .toSorted(([, a], [, b]) => b - a)
      .slice(0, limit)
      .map(([path, bytes]): Largest => ({
        path: path as AbsolutePath,
        sized: measured(bytes, completeAt(walked, path)),
      }));
  });

// `volumeRoot` is the volume being measured: a path on another device is
// OtherDevice.
export const duWalker = (volumeRoot: AbsolutePath, cache: SizeCacheApi, now: EpochSeconds) =>
  Layer.effect(
    Walker,
    Effect.gen(function* () {
      const device = yield* Effect.promise(() => lstat(volumeRoot).then((stats) => stats.dev));
      const kept = yield* cache.known;
      const known = Map.groupBy(kept.values(), (one) => one.fingerprint);
      const walking = yield* Semaphore.make(WALKS);
      const context: Context = { device, cache, known, walking, now, walks: new Map() };
      return {
        size: (paths) => sizeAll(context, paths),
        largest: (root, depth, limit) => largest(context, root, depth, limit),
      };
    }),
  );
