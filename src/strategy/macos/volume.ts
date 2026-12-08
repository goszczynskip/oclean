// Read without elevated rights:
// - Capacity and "Available": NSURL volumeTotalCapacity / volumeAvailableCapacity (Finder's figure).
//   Purgeable (local snapshots, evictable iCloud files) is volumeAvailableCapacityForImportantUsage
//   less it. Read through `osascript -l JavaScript` (~0.15 s; `swift -e` takes over a second,
//   `diskutil info` does not know it). Without osascript: statfs's free space, nothing purgeable.
// - The container's other volumes: `diskutil info -plist /` names the container, `diskutil apfs list
//   -plist` its volumes, converted to JSON by plutil.
import { Effect, Layer, Schema } from "effect";
import type { Volume } from "../../domain/measure.ts";
import { type AbsolutePath, Bytes } from "../../domain/primitives.ts";
import { DiskUsageError } from "../../errors.ts";
import { exec } from "../../system/exec.ts";
import { DiskUsage, type SystemVolume, systemVolume } from "../DiskUsage.ts";

const failed = (tool: string, message: string) => new DiskUsageError({ tool, message });

// Prints [total, available, available for important usage] for the folder given, as JSON.
const NSURL_SCRIPT = [
  'ObjC.import("Foundation");',
  "function run(argv) {",
  '  const keys = ["NSURLVolumeTotalCapacityKey", "NSURLVolumeAvailableCapacityKey", ' +
    '"NSURLVolumeAvailableCapacityForImportantUsageKey"];',
  "  const values = $.NSURL.fileURLWithPath(argv[0]).resourceValuesForKeysError($(keys), null);",
  "  return JSON.stringify(keys.map((key) => {",
  "    const value = values.objectForKey(key);",
  "    return value.isNil() ? null : Number(value.longLongValue);",
  "  }));",
  "}",
].join("\n");

export const NsurlCapacities = Schema.fromJsonString(
  Schema.Tuple([Schema.NullOr(Bytes), Schema.NullOr(Bytes), Schema.NullOr(Bytes)]),
);

// The volume with Finder's capacity and available space; statfs's when the
// script could not tell them. Purgeable is what counts as available for
// important usage beyond Finder's available, never below nothing.
export const withCapacities = (
  statfs: Volume,
  capacities: readonly [Bytes | null, Bytes | null, Bytes | null] | null,
): Volume => {
  if (capacities === null) return statfs;
  const [total, available, important] = capacities;
  const finders = available ?? statfs.availableBytes;
  return {
    totalBytes: total ?? statfs.totalBytes,
    availableBytes: finders,
    purgeableBytes: Bytes.make(Math.max(0, (important ?? finders) - finders)),
  };
};

const capacities = (at: AbsolutePath) =>
  exec("osascript", ["-l", "JavaScript", "-e", NSURL_SCRIPT, at]).pipe(
    Effect.flatMap((text) => Schema.decodeEffect(NsurlCapacities)(text.trim())),
    Effect.orElseSucceed(() => null),
  );

export const finderVolume = (at: AbsolutePath): Effect.Effect<Volume, DiskUsageError> =>
  Effect.gen(function* () {
    const statfs = yield* systemVolume(at);
    return withCapacities(statfs, yield* capacities(at));
  });

export const DiskInfo = Schema.fromJsonString(
  Schema.Struct({ APFSContainerReference: Schema.String }),
);

const ApfsVolume = Schema.Struct({
  Name: Schema.String,
  Roles: Schema.Array(Schema.String),
  CapacityInUse: Bytes,
});

export const ApfsList = Schema.fromJsonString(
  Schema.Struct({
    Containers: Schema.Array(
      Schema.Struct({ ContainerReference: Schema.String, Volumes: Schema.Array(ApfsVolume) }),
    ),
  }),
);

// The owner's data volume: what the categories measure.
const DATA_ROLE = "Data";

// The container's volumes besides the data volume, largest first.
export const systemVolumesOf = (
  list: typeof ApfsList.Type,
  container: string,
): ReadonlyArray<SystemVolume> =>
  (list.Containers.find((one) => one.ContainerReference === container)?.Volumes ?? [])
    .filter((volume) => !volume.Roles.includes(DATA_ROLE))
    .map((volume) => ({
      name: volume.Name,
      role: volume.Roles[0] ?? "Other",
      bytes: volume.CapacityInUse,
    }))
    .toSorted((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));

// A fixed pipeline: diskutil's plist as JSON.
const plistAsJson = (diskutilArgs: string) =>
  exec("/bin/sh", [
    "-c",
    `/usr/sbin/diskutil ${diskutilArgs} | /usr/bin/plutil -convert json -o - -`,
  ]);

const decodeWith = <A>(schema: Schema.Codec<A, string>, text: string) =>
  Schema.decodeEffect(schema)(text).pipe(
    Effect.mapError((issue) => failed("diskutil", `unexpected output: ${issue.message}`)),
  );

export const apfsSystemVolumes: Effect.Effect<
  ReadonlyArray<SystemVolume>,
  DiskUsageError
> = Effect.gen(function* () {
  const [info, list] = yield* Effect.all(
    [plistAsJson("info -plist /"), plistAsJson("apfs list -plist")],
    { concurrency: 2 },
  ).pipe(Effect.mapError((error) => failed("diskutil", error.message)));
  const container = yield* decodeWith(DiskInfo, info);
  return systemVolumesOf(yield* decodeWith(ApfsList, list), container.APFSContainerReference);
});

// The DiskUsage on macOS: the volume as Finder tells it, and the startup
// container's other volumes.
export const macDiskUsage = (home: AbsolutePath) =>
  Layer.succeed(DiskUsage, {
    id: "macos",
    volume: finderVolume(home),
    systemVolumes: apfsSystemVolumes,
  });
