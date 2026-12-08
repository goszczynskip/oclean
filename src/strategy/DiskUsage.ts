// Implementations (src/strategy/macos/volume.ts) are chosen in src/cli/layers.ts by platform.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { statfs } from "node:fs/promises";
import { Context, Effect, Layer, Schema } from "effect";
import type { Volume } from "../domain/measure.ts";
import { type AbsolutePath, Bytes } from "../domain/primitives.ts";
import { DiskUsageError } from "../errors.ts";
import { NOT_IMPLEMENTED } from "./availability.ts";

// A volume of the startup disk besides the owner's data (the system, its
// boot files, swap, recovery): space nothing here can free.
export const SystemVolume = Schema.Struct({
  name: Schema.String,
  // What the system uses it for: "System", "Preboot", "VM", "Recovery".
  role: Schema.String,
  bytes: Bytes,
});
export type SystemVolume = typeof SystemVolume.Type;

export interface DiskUsageApi {
  readonly id: string;
  // The volume that holds the owner's home folder.
  readonly volume: Effect.Effect<Volume, DiskUsageError>;
  // The other volumes sharing its space; none where volumes share nothing.
  readonly systemVolumes: Effect.Effect<ReadonlyArray<SystemVolume>, DiskUsageError>;
}

// The volume as the operating system reports it, for the folder `at`; what is
// available is what is free, the system telling nothing purgeable.
export const systemVolume = (at: AbsolutePath): Effect.Effect<Volume, DiskUsageError> =>
  Effect.tryPromise({
    try: () => statfs(at),
    catch: (cause) => new DiskUsageError({ tool: "statfs", message: String(cause) }),
  }).pipe(
    Effect.map((stats) => {
      return {
        totalBytes: Bytes.make(stats.blocks * stats.bsize),
        availableBytes: Bytes.make(stats.bavail * stats.bsize),
        purgeableBytes: Bytes.make(0),
      };
    }),
  );

export class DiskUsage extends Context.Service<DiskUsage, DiskUsageApi>()("mac-cleanup/DiskUsage") {
  // Only the volume, from the operating system.
  static readonly none = (home: AbsolutePath) =>
    Layer.succeed(DiskUsage, {
      id: "none",
      volume: systemVolume(home),
      systemVolumes: Effect.succeed([]),
    });

  // Not even the volume; for tests and platforms where statfs is missing.
  static readonly unavailable = Layer.succeed(DiskUsage, {
    id: "unavailable",
    volume: Effect.fail(new DiskUsageError({ tool: "none", message: NOT_IMPLEMENTED })),
    systemVolumes: Effect.fail(new DiskUsageError({ tool: "none", message: NOT_IMPLEMENTED })),
  });
}
