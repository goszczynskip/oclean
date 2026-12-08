// Docker writes sizes in decimal units ("8.209GB", "0B") and times as
// "2026-12-01 20:48:27 +0100 CET".
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema, SchemaGetter } from "effect";
import { Bytes, DAY_SECONDS, DayCount, EpochSeconds } from "../../../domain/primitives.ts";

const UNITS: Readonly<Record<string, number>> = {
  B: 1,
  kB: 1e3,
  KB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
  PB: 1e15,
};

// NaN for anything that is not a size, which Bytes then refuses.
const parseSize = (text: string): number => {
  const trimmed = text.trim();
  const unitAt = trimmed.search(/[A-Za-z]/);
  if (unitAt <= 0) return Number.NaN;
  const factor = UNITS[trimmed.slice(unitAt)];
  if (factor === undefined) return Number.NaN;
  return Math.round(Number(trimmed.slice(0, unitAt)) * factor);
};

export const DockerSize = Schema.String.pipe(
  Schema.decodeTo(Bytes, {
    decode: SchemaGetter.transform(parseSize),
    encode: SchemaGetter.transform((bytes: number) => `${bytes}B`),
  }),
);

// "2026-10-12 12:54:42.081847008 +0000 UTC": a day, a time and an offset; the
// zone's name is only a label.
const parseTime = (text: string): number => {
  const [day, time, offset] = text.split(" ");
  if (day === undefined || time === undefined || offset?.length !== 5) return Number.NaN;
  const iso = `${day}T${time.slice(0, 12)}${offset.slice(0, 3)}:${offset.slice(3)}`;
  return Math.floor(Date.parse(iso) / 1000);
};

export const DockerTime = Schema.String.pipe(
  Schema.decodeTo(EpochSeconds, {
    decode: SchemaGetter.transform(parseTime),
    encode: SchemaGetter.transform((seconds: number) => new Date(seconds * 1000).toISOString()),
  }),
);

// `docker info --format '{{json .}}'`. With the daemon down it still prints,
// with ServerErrors and an empty ServerVersion.
export const DockerInfo = Schema.fromJsonString(
  Schema.Struct({
    ServerVersion: Schema.String,
    DockerRootDir: Schema.String,
    OperatingSystem: Schema.String,
    Name: Schema.optionalKey(Schema.String),
    ServerErrors: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  }),
);
export type DockerInfo = typeof DockerInfo.Type;

// Why the daemon cannot be used, or null when it answers.
export const daemonProblem = (info: DockerInfo): string | null => {
  const errors = info.ServerErrors ?? [];
  if (errors.length > 0) return errors.join("; ");
  return info.ServerVersion === "" ? "the daemon did not say its version" : null;
};

// One line of `docker system df --format json`.
export const DfRow = Schema.fromJsonString(
  Schema.Struct({
    Type: Schema.Literals(["Images", "Containers", "Local Volumes", "Build Cache"]),
    Size: DockerSize,
  }),
);
export type DfRow = typeof DfRow.Type;

const ImageRecord = Schema.Struct({
  Containers: Schema.FiniteFromString,
  CreatedAt: DockerTime,
  Repository: Schema.String,
  Tag: Schema.String,
  UniqueSize: DockerSize,
});
type ImageRecord = typeof ImageRecord.Type;

const BuildRecord = Schema.Struct({
  CreatedAt: DockerTime,
  LastUsedAt: Schema.optionalKey(DockerTime),
  InUse: Schema.Literals(["true", "false"]),
  Size: DockerSize,
});

// `docker system df -v --format json`: only what pruning needs.
export const DfVerbose = Schema.fromJsonString(
  Schema.Struct({
    Images: Schema.NullOr(Schema.Array(ImageRecord)),
    BuildCache: Schema.NullOr(Schema.Array(BuildRecord)),
  }),
);
export type DfVerbose = typeof DfVerbose.Type;

export const DfLabels = {
  Images: "Images",
  Containers: "Containers",
  "Local Volumes": "Volumes",
  "Build Cache": "Build cache",
} as const;

export const sizeOf = (rows: ReadonlyArray<DfRow>, type: DfRow["Type"]) =>
  rows.filter((row) => row.Type === type).reduce((sum, row) => sum + row.Size, 0);

export const totalOf = (rows: ReadonlyArray<DfRow>) => rows.reduce((sum, row) => sum + row.Size, 0);

// What a prune removes: untagged images, images unused for some days, build
// cache unused for some days. Never volumes, never containers.
export const Prune = Schema.Literals(["DanglingImages", "UnusedImages", "BuildCache"]);
export type Prune = typeof Prune.Type;

export interface PruneEstimate {
  readonly what: Prune;
  // Null for a prune without an age filter (dangling images).
  readonly olderThanDays: DayCount | null;
  // A lower bound: layers two pruned images share are not counted.
  readonly bytes: number;
}

const dangling = (image: ImageRecord) => image.Repository === "<none>" && image.Tag === "<none>";

// The prune that removes an image now: none while a container uses it.
const pruneOf = (image: ImageRecord, before: number): Prune | null => {
  if (image.Containers > 0) return null;
  if (dangling(image)) return "DanglingImages";
  return image.CreatedAt < before ? "UnusedImages" : null;
};

export const pruneEstimates = (
  verbose: DfVerbose,
  now: EpochSeconds,
  olderThanDays: DayCount,
): ReadonlyArray<PruneEstimate> => {
  const before = now - olderThanDays * DAY_SECONDS;
  const images = verbose.Images ?? [];
  const freedBy = (what: Prune) =>
    images
      .filter((image) => pruneOf(image, before) === what)
      .reduce((sum, image) => sum + image.UniqueSize, 0);
  const idleCache = (verbose.BuildCache ?? []).filter(
    (record) => record.InUse === "false" && (record.LastUsedAt ?? record.CreatedAt) < before,
  );
  return [
    { what: "DanglingImages", olderThanDays: null, bytes: freedBy("DanglingImages") },
    { what: "UnusedImages", olderThanDays, bytes: freedBy("UnusedImages") },
    {
      what: "BuildCache",
      olderThanDays,
      bytes: idleCache.reduce((sum, record) => sum + record.Size, 0),
    },
  ];
};

const untilFilter = (olderThanDays: DayCount | null) =>
  olderThanDays === null ? [] : ["--filter", `until=${olderThanDays * 24}h`];

// The command each prune runs, against one engine: Docker's own, never a
// removal by hand.
export const pruneArgv = (
  context: string,
  what: Prune,
  olderThanDays: DayCount | null,
): readonly [string, ...Array<string>] => {
  const docker = ["docker", "--context", context] as const;
  if (what === "DanglingImages") return [...docker, "image", "prune", "-f"];
  if (what === "UnusedImages") {
    return [...docker, "image", "prune", "-a", "-f", ...untilFilter(olderThanDays)];
  }
  return [...docker, "builder", "prune", "-f", ...untilFilter(olderThanDays)];
};

// Podman's own image prunes, through the machine's connection.
export const podmanPruneArgv = (
  connection: string,
  what: Exclude<Prune, "BuildCache">,
  olderThanDays: DayCount | null,
): readonly [string, ...Array<string>] => {
  const podman = ["podman", "--connection", connection, "image", "prune", "-f"] as const;
  return what === "DanglingImages" ? podman : [...podman, "-a", ...untilFilter(olderThanDays)];
};

const decodeSize = Schema.decodeUnknownOption(DockerSize);

// "Total reclaimed space: 1.2GB" (images) or "Total:	6.6GB" (build cache);
// null when the output says neither.
export const reclaimedFrom = (output: string): Bytes | null => {
  const totals = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("Total reclaimed space:") || line.startsWith("Total:"));
  const last = totals.at(-1);
  if (last === undefined) return null;
  const size = decodeSize(last.slice(last.indexOf(":") + 1));
  return size._tag === "Some" ? size.value : null;
};
