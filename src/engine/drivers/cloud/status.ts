// As the machine tells it without opening the file:
// - uploaded: kMDItemIsUploaded 1 and kMDItemIsUploading 0 (`mdls -raw`: one value per attribute,
//   alphabetical, NUL between values: shared/mdls.ts);
// - pinned: Finder's Keep Downloaded (a provider's Always Keep on This Device) is the
//   com.apple.fileprovider.pinned xattr, on the file or any folder above it in its cloud folder
//   (`xattr` prints "<path>: <name>" per attribute).
// A reader that cannot make sense of an answer returns null: could not tell.
import { basename, dirname } from "node:path";
import { Effect } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import { mdlsValues } from "../shared/mdls.ts";

const PINNED = "com.apple.fileprovider.pinned";

// Paths per call, well within the argument list's limit.
const STATUS_BATCH = 200;

export const batches = <A>(items: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: Math.ceil(items.length / STATUS_BATCH) }, (_, n) =>
    items.slice(n * STATUS_BATCH, (n + 1) * STATUS_BATCH),
  );

const uploadArgv = (paths: ReadonlyArray<AbsolutePath>) =>
  [
    "/usr/bin/mdls",
    "-raw",
    "-nullMarker",
    "",
    "-name",
    "kMDItemIsUploaded",
    "-name",
    "kMDItemIsUploading",
    ...paths,
  ] as const;

// The paths not fully uploaded (or that Spotlight does not know); null when
// the answer does not hold two values per path.
export const notUploaded = (
  paths: ReadonlyArray<AbsolutePath>,
  said: string,
): ReadonlyArray<AbsolutePath> | null => {
  const values = mdlsValues(said, paths.length * 2);
  if (values === null) return null;
  return paths.filter((_, index) => values[index * 2] !== "1" || values[index * 2 + 1] !== "0");
};

const CLOUD_PARENTS = new Set(["CloudStorage", "Mobile Documents"]);

// The folders above `path` up to its cloud folder's root (the folder right
// inside ~/Library/CloudStorage or ~/Library/Mobile Documents), nearest first.
export const cloudAncestors = (path: AbsolutePath): ReadonlyArray<AbsolutePath> => {
  const found: Array<AbsolutePath> = [];
  let current = dirname(path) as AbsolutePath;
  while (current !== "/" && !CLOUD_PARENTS.has(basename(current))) {
    found.push(current);
    if (CLOUD_PARENTS.has(basename(dirname(current)))) return found;
    current = dirname(current) as AbsolutePath;
  }
  return found;
};

const xattrArgv = (paths: ReadonlyArray<AbsolutePath>) => ["/usr/bin/xattr", ...paths] as const;

// The paths among `asked` that carry the pinned attribute. Asked about one
// path, xattr prints the names alone.
export const pinnedAmong = (
  asked: ReadonlyArray<AbsolutePath>,
  said: string,
): ReadonlySet<AbsolutePath> => {
  const lines = said.split("\n");
  const [only] = asked;
  if (asked.length === 1 && only !== undefined) {
    return new Set(lines.some((line) => line.startsWith(PINNED)) ? [only] : []);
  }
  const longestFirst = asked.toSorted((a, b) => b.length - a.length);
  const pinned = new Set<AbsolutePath>();
  for (const line of lines) {
    const path = longestFirst.find((one) => line.startsWith(`${one}: `));
    if (path !== undefined && line.slice(path.length + 2).startsWith(PINNED)) pinned.add(path);
  }
  return pinned;
};

// The files kept on this device: pinned themselves or below a pinned folder.
export const keptOnDevice = (
  files: ReadonlyArray<AbsolutePath>,
  pinned: ReadonlySet<AbsolutePath>,
): ReadonlyArray<AbsolutePath> =>
  files.filter((file) => pinned.has(file) || cloudAncestors(file).some((dir) => pinned.has(dir)));

// Every path to ask `xattr` about: the files and the folders above them.
const pinCandidates = (files: ReadonlyArray<AbsolutePath>) => [
  ...new Set([...files, ...files.flatMap((file) => cloudAncestors(file))]),
];

// Runs a tool; null when it failed or could not run.
export type Ask<R> = (
  argv: readonly [string, ...Array<string>],
) => Effect.Effect<string | null, never, R>;

const uploadsPending = <R>(ask: Ask<R>, files: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const waiting: Array<AbsolutePath> = [];
    for (const batch of batches(files)) {
      const said = yield* ask(uploadArgv(batch));
      const left = said === null ? null : notUploaded(batch, said);
      if (left === null) return null;
      waiting.push(...left);
    }
    return waiting;
  });

const pinnedPaths = <R>(ask: Ask<R>, files: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const pinned = new Set<AbsolutePath>();
    for (const batch of batches(pinCandidates(files))) {
      const said = yield* ask(xattrArgv(batch));
      if (said === null) return null;
      for (const path of pinnedAmong(batch, said)) pinned.add(path);
    }
    return pinned;
  });

// The files that must keep their local copy now (not uploaded, or kept on
// this device); null when that cannot be told.
export const heldBack = <R>(ask: Ask<R>, files: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const waiting = yield* uploadsPending(ask, files);
    const pinned = yield* pinnedPaths(ask, files);
    if (waiting === null || pinned === null) return null;
    return [...new Set([...waiting, ...keptOnDevice(files, pinned)])];
  });
