// Drivers never run `du` themselves. Every implementation:
// - never crosses filesystems (`du -x`: CoreDevice's DeviceFS is OtherDevice, not 32 GB of phantom
//   bytes);
// - never materializes cloud files (Apple's `du` sets vfs.nspace.prevent_materialization);
// - reports a folder it may not read (TCC, no Full Disk Access) as Unreadable, never 0.
// Laws: tests/oracles/ownership.oracle.test.ts (O4)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Context, Effect, Layer, Schema } from "effect";
import { isStrictlyUnder } from "../domain/paths.ts";
import { AbsolutePath, Bytes } from "../domain/primitives.ts";

export const Sized = Schema.Union([
  // Local bytes on this volume; `complete` is false when some files inside
  // could not be read (a lower bound).
  Schema.TaggedStruct("Measured", { bytes: Bytes, complete: Schema.Boolean }),
  Schema.TaggedStruct("Unreadable", { reason: Schema.String }),
  // On another filesystem than the volume being measured.
  Schema.TaggedStruct("OtherDevice", {}),
  Schema.TaggedStruct("Missing", {}),
  // Nobody sized it (the walker was not asked, or gave no answer for it): its
  // bytes are not known, never a complete zero.
  Schema.TaggedStruct("NotSized", {}),
]);
export type Sized = typeof Sized.Type;

export interface Largest {
  readonly path: AbsolutePath;
  readonly sized: Sized;
}

export interface WalkerApi {
  // Each path's size. Paths may nest: one walk of the outer path sizes the
  // inner ones too.
  readonly size: (
    paths: ReadonlyArray<AbsolutePath>,
  ) => Effect.Effect<ReadonlyMap<AbsolutePath, Sized>>;
  // The biggest folders under `root`, down to `depth` levels, biggest first:
  // what the residual owner lists as unknown candidates.
  readonly largest: (
    root: AbsolutePath,
    depth: number,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<Largest>>;
}

export class Walker extends Context.Service<Walker, WalkerApi>()("mac-cleanup/engine/Walker") {
  // A walker that knows these sizes and nothing else (tests, previews).
  static readonly fixed = (sizes: ReadonlyMap<AbsolutePath, Sized>) =>
    Layer.succeed(Walker, fixedWalker(sizes));
}

// A walker that knows these sizes and nothing else.
export const fixedWalker = (sizes: ReadonlyMap<AbsolutePath, Sized>): WalkerApi => ({
  size: (paths) =>
    Effect.succeed(
      new Map(paths.map((path) => [path, sizes.get(path) ?? { _tag: "NotSized" }] as const)),
    ),
  largest: (root, _depth, limit) =>
    Effect.succeed(
      [...sizes]
        .filter(([path]) => isStrictlyUnder(path, root))
        .map(([path, sized]) => ({ path, sized }))
        .toSorted((a, b) => bytesOf(b.sized) - bytesOf(a.sized))
        .slice(0, limit),
    ),
});

export const bytesOf = (sized: Sized): number => (sized._tag === "Measured" ? sized.bytes : 0);

// The path, if Schema accepts it; for implementations reading tool output.
export const pathOf = Schema.decodeUnknownOption(AbsolutePath);
