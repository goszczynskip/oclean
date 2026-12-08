// Each file comes back Freed (its bytes as measured after the eviction, never as the call claims)
// or Kept, with why; the service never fails as a whole. On macOS: macos/cloudEvictor.ts.
import { Context, Effect, Layer } from "effect";
import type { AbsolutePath } from "../domain/primitives.ts";

export type Evicted =
  | { readonly _tag: "Freed"; readonly path: AbsolutePath; readonly bytes: number }
  | { readonly _tag: "Kept"; readonly path: AbsolutePath; readonly reason: string };

// Whether files outside iCloud Drive can be evicted here (iCloud Drive has
// `brctl evict` besides); why not, as the owner reads it.
export type EvictorReadiness =
  | { readonly _tag: "Ready" }
  | { readonly _tag: "Unavailable"; readonly reason: string };

export interface CloudEvictorApi {
  readonly readiness: Effect.Effect<EvictorReadiness>;
  readonly evict: (paths: ReadonlyArray<AbsolutePath>) => Effect.Effect<ReadonlyArray<Evicted>>;
}

export const NEEDS_TOOLS = "needs Xcode Command Line Tools (xcode-select --install)";

// Nothing can be evicted, for this reason: every file is kept.
export const unavailableEvictor = (reason: string): CloudEvictorApi => ({
  readiness: Effect.succeed({ _tag: "Unavailable", reason }),
  evict: (paths) => Effect.succeed(paths.map((path): Evicted => ({ _tag: "Kept", path, reason }))),
});

export class CloudEvictor extends Context.Service<CloudEvictor, CloudEvictorApi>()(
  "mac-cleanup/engine/CloudEvictor",
) {
  // Nothing can be evicted here (another platform, a test without it).
  static readonly unavailable = (reason: string) =>
    Layer.succeed(CloudEvictor, unavailableEvictor(reason));

  // A test's machine: ready, and each path freed or kept as `outcomes` says
  // (a missing one is kept); records what it was asked to evict.
  static readonly fixed = (
    outcomes: Readonly<Record<string, Evicted>>,
    asked: Array<AbsolutePath> = [],
  ) =>
    Layer.succeed(CloudEvictor, {
      readiness: Effect.succeed<EvictorReadiness>({ _tag: "Ready" }),
      evict: (paths) =>
        Effect.sync(() => {
          asked.push(...paths);
          return paths.map(
            (path): Evicted => outcomes[path] ?? { _tag: "Kept", path, reason: "not scripted" },
          );
        }),
    });
}

// What one step's evictions say: the bytes freed and the files kept, why.
export const summaryOf = (results: ReadonlyArray<Evicted>) => {
  const freed = results.flatMap((one) => (one._tag === "Freed" ? [one.bytes] : []));
  const kept = results.flatMap((one) => (one._tag === "Kept" ? [one] : []));
  const reasons = [...Map.groupBy(kept, (one) => one.reason)].map(
    ([reason, files]) => `${files.length} kept: ${reason}`,
  );
  return {
    freedBytes: freed.reduce((total, bytes) => total + bytes, 0),
    note: reasons.length === 0 ? null : reasons.join("; "),
  };
};
