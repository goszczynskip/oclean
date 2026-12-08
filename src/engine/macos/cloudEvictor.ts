// evict.swift (FileManager.evictUbiquitousItem, what Finder's Remove Download does), compiled with
// `xcrun swiftc` on first use, named by its source's sha256. Only a file holding no blocks
// afterwards is Freed, whatever the call said (a timed-out call may still have evicted). Without a
// compiler, iCloud Drive's files still go with `brctl evict`; others are kept.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Option, Schema } from "effect";
import type { AbsolutePath } from "../../domain/primitives.ts";
import type { Outcome } from "../../system/exec.ts";
import {
  CloudEvictor,
  type CloudEvictorApi,
  type Evicted,
  NEEDS_TOOLS,
  unavailableEvictor,
} from "../evictor.ts";
import { liveRunner, type Runner } from "./guardProbes.ts";

const COMPILE_MS = 180_000;
const EVICT_MS = 30_000;
const FIND_MS = 10_000;
const BLOCK = 512;

export interface EvictorMachine {
  readonly stateDir: string;
  readonly source: string;
  readonly run: Runner;
  // Allocated 512-byte blocks; null when the file is gone or unreadable.
  readonly blocks: (path: AbsolutePath) => Effect.Effect<number | null>;
}

const NsError = Schema.Struct({ domain: Schema.String, code: Schema.Int });

export const HelperAnswer = Schema.fromJsonString(
  Schema.Struct({
    path: Schema.String,
    ubiquitous: Schema.NullOr(Schema.Boolean),
    ok: Schema.Boolean,
    error: Schema.NullOr(
      Schema.Struct({
        ...NsError.fields,
        message: Schema.String,
        underlying: Schema.NullOr(NsError),
      }),
    ),
  }),
);
export type HelperAnswer = typeof HelperAnswer.Type;

const UNSYNCED: readonly [string, number] = ["NSFileProviderErrorDomain", -2008];
const IN_USE: ReadonlyArray<readonly [string, number]> = [
  ["NSPOSIXErrorDomain", 16],
  ["NSCocoaErrorDomain", 255],
];

// Why the helper did not evict the file, as the owner reads it.
export const refusalOf = (answer: HelperAnswer): string => {
  if (answer.ubiquitous !== true) return "not a cloud file";
  const error = answer.error;
  if (error === null) return "not evicted";
  const said = [error, ...(error.underlying === null ? [] : [error.underlying])];
  const has = ([domain, code]: readonly [string, number]) =>
    said.some((one) => one.domain === domain && one.code === code);
  if (has(UNSYNCED)) return "changes not uploaded yet";
  if (IN_USE.some((one) => has(one))) return "in use";
  return `${error.message} (${error.domain} ${error.code})`;
};

// Why a file still holds blocks after the call.
export const keptAfter = (outcome: Outcome): string => {
  if (outcome._tag === "TimedOut") return "the eviction timed out";
  if (outcome._tag === "Failed") return `the eviction helper could not run: ${outcome.message}`;
  const answer = Schema.decodeUnknownOption(HelperAnswer)(outcome.stdout.trim());
  if (Option.isNone(answer)) return "the eviction helper's answer could not be read";
  return answer.value.ok ? "still on this Mac after the eviction" : refusalOf(answer.value);
};

export const helperPaths = (stateDir: string, source: string) => {
  const sha = createHash("sha256").update(source).digest("hex");
  const dir = join(stateDir, "evict-helper");
  return { dir, swift: join(dir, `evict-${sha}.swift`), binary: join(dir, `evict-${sha}`) };
};

const exists = (path: string) =>
  Effect.promise(() =>
    lstat(path).then(
      () => true,
      () => false,
    ),
  );

const ICLOUD = "/Library/Mobile Documents/";

// The helper, built when missing; the reason when it cannot be.
const build = (machine: EvictorMachine) =>
  Effect.gen(function* () {
    const paths = helperPaths(machine.stateDir, machine.source);
    if (yield* exists(paths.binary)) return { binary: paths.binary } as const;
    const building = `${paths.binary}.building-${process.pid}`;
    yield* Effect.promise(async () => {
      await mkdir(paths.dir, { recursive: true });
      await writeFile(paths.swift, machine.source);
    });
    const argv = ["/usr/bin/xcrun", "swiftc", "-O", "-o", building, paths.swift] as const;
    const outcome = yield* machine.run(argv, COMPILE_MS);
    if (outcome._tag === "Exited" && outcome.code === 0 && (yield* exists(building))) {
      yield* Effect.promise(() => rename(building, paths.binary));
      return { binary: paths.binary } as const;
    }
    yield* Effect.promise(() => rm(building, { force: true }));
    return { reason: `could not build the eviction helper (${NEEDS_TOOLS})` } as const;
  });

const readiness = (machine: EvictorMachine) =>
  Effect.gen(function* () {
    if (yield* exists(helperPaths(machine.stateDir, machine.source).binary)) {
      return { _tag: "Ready" } as const;
    }
    const found = yield* machine.run(["/usr/bin/xcrun", "--find", "swiftc"], FIND_MS);
    return found._tag === "Exited" && found.code === 0
      ? ({ _tag: "Ready" } as const)
      : ({ _tag: "Unavailable", reason: NEEDS_TOOLS } as const);
  });

type Built = { readonly binary: string } | { readonly reason: string };

// The call that evicts one file, or why there is none.
const callFor = (built: Built, path: AbsolutePath) => {
  if ("binary" in built) return [built.binary, path] as const;
  return path.includes(ICLOUD) ? (["/usr/bin/brctl", "evict", path] as const) : built.reason;
};

const evictOne = (machine: EvictorMachine, built: Built, path: AbsolutePath) =>
  Effect.gen(function* () {
    const before = yield* machine.blocks(path);
    if (before === null) return { _tag: "Kept", path, reason: "it is gone" } satisfies Evicted;
    if (before === 0) return { _tag: "Freed", path, bytes: 0 } satisfies Evicted;
    const call = callFor(built, path);
    if (typeof call === "string") return { _tag: "Kept", path, reason: call } satisfies Evicted;
    const outcome = yield* machine.run(call, EVICT_MS);
    const after = yield* machine.blocks(path);
    if (after === 0) return { _tag: "Freed", path, bytes: before * BLOCK } satisfies Evicted;
    const reason = call[0] === "/usr/bin/brctl" ? "brctl could not evict it" : keptAfter(outcome);
    return { _tag: "Kept", path, reason } satisfies Evicted;
  });

export const makeEvictor = (machine: EvictorMachine) =>
  Effect.gen(function* () {
    const built = yield* Effect.cached(build(machine));
    return {
      readiness: readiness(machine),
      evict: (paths) =>
        Effect.gen(function* () {
          const helper = yield* built;
          return yield* Effect.forEach(paths, (path) => evictOne(machine, helper, path));
        }),
    } satisfies CloudEvictorApi;
  });

const liveBlocks = (path: AbsolutePath) =>
  Effect.promise(() =>
    lstat(path).then(
      (stats) => stats.blocks,
      () => null,
    ),
  );

const SOURCE = new URL("evict.swift", import.meta.url);

// The evictor of this Mac, its helper kept in `stateDir`.
export const macCloudEvictor = (stateDir: string) =>
  Layer.effect(
    CloudEvictor,
    Effect.gen(function* () {
      const source = yield* Effect.promise(() => readFile(SOURCE, "utf8").catch(() => null));
      if (source === null) return unavailableEvictor("the eviction helper's source is missing");
      return yield* makeEvictor({ stateDir, source, run: liveRunner, blocks: liveBlocks });
    }),
  );
