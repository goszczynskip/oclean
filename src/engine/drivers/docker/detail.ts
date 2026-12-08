// Docker keeps no "last used" for an image: its creation time is what there is.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Option, Schema } from "effect";
import { Bytes, type EpochSeconds } from "../../../domain/primitives.ts";
import { DockerSize, DockerTime } from "./output.ts";

const DetailImage = Schema.Struct({
  ID: Schema.String,
  Repository: Schema.String,
  Tag: Schema.String,
  Containers: Schema.FiniteFromString,
  CreatedAt: Schema.String,
  UniqueSize: DockerSize,
});

const DetailContainer = Schema.Struct({
  ID: Schema.String,
  Names: Schema.String,
  Image: Schema.String,
  State: Schema.String,
  Status: Schema.String,
  Size: Schema.String,
  CreatedAt: Schema.String,
  Mounts: Schema.String,
});

const DetailVolume = Schema.Struct({
  Name: Schema.String,
  Links: Schema.FiniteFromString,
  // "N/A" when Docker did not size it.
  Size: Schema.String,
});

const DetailCache = Schema.Struct({
  InUse: Schema.Literals(["true", "false"]),
  Size: DockerSize,
});

const DfDetail = Schema.fromJsonString(
  Schema.Struct({
    Images: Schema.NullOr(Schema.Array(DetailImage)),
    Containers: Schema.optionalKey(Schema.NullOr(Schema.Array(DetailContainer))),
    Volumes: Schema.optionalKey(Schema.NullOr(Schema.Array(DetailVolume))),
    BuildCache: Schema.NullOr(Schema.Array(DetailCache)),
  }),
);
type DfDetail = typeof DfDetail.Type;

interface ImageItem {
  readonly id: string;
  readonly repository: string;
  readonly tag: string;
  readonly bytes: Bytes;
  readonly created: EpochSeconds | null;
  readonly containers: number;
  readonly usedBy: ReadonlyArray<string>;
}

interface ContainerItem {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly state: string;
  readonly status: string;
  readonly bytes: Bytes;
  readonly created: EpochSeconds | null;
}

interface VolumeItem {
  readonly name: string;
  readonly bytes: Bytes | null;
  readonly usedBy: ReadonlyArray<{ readonly name: string; readonly running: boolean }>;
  // How many containers Docker says reference it (those listed or not).
  readonly links: number;
}

export interface Detail {
  // Every image but the dangling ones no container uses (those are `dangling`).
  readonly images: ReadonlyArray<ImageItem>;
  readonly dangling: { readonly count: number; readonly bytes: Bytes };
  // Containers that are not running; running ones are never listed.
  readonly containers: ReadonlyArray<ContainerItem>;
  readonly volumes: ReadonlyArray<VolumeItem>;
  readonly buildCache: { readonly bytes: Bytes; readonly records: number; readonly idle: number };
}

const sizeOf = Schema.decodeUnknownOption(DockerSize);
const timeOf = Schema.decodeUnknownOption(DockerTime);

const bytesOr = (text: string) => Option.getOrNull(sizeOf(text.split(" (")[0] ?? text));
const timeOrNull = (text: string) => Option.getOrNull(timeOf(text));

type Image = typeof DetailImage.Type;
type Container = typeof DetailContainer.Type;

const isDangling = (image: Image) => image.Repository === "<none>" && image.Tag === "<none>";

// A container's image as it names it: `repo:tag`, `repo:tag@sha256:…`, or
// the image's id (whole or short, with or without `sha256:`).
const usesImage = (container: Container, image: Image) => {
  const tagged = `${image.Repository}:${image.Tag}`;
  const named = container.Image;
  if (!isDangling(image) && (named === tagged || named.startsWith(`${tagged}@`))) return true;
  const bare = image.ID.replace(/^sha256:/, "");
  const given = named.replace(/^sha256:/, "");
  return given.length >= 12 && bare.startsWith(given);
};

const mounted = (container: Container) =>
  container.Mounts.split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "");

const imageItem = (image: Image, containers: ReadonlyArray<Container>): ImageItem => ({
  id: image.ID,
  repository: image.Repository,
  tag: image.Tag,
  bytes: image.UniqueSize,
  created: timeOrNull(image.CreatedAt),
  containers: image.Containers,
  usedBy: containers.filter((one) => usesImage(one, image)).map((one) => one.Names),
});

const containerItem = (container: Container): ContainerItem => ({
  id: container.ID,
  name: container.Names,
  image: container.Image,
  state: container.State,
  status: container.Status,
  bytes: bytesOr(container.Size) ?? Bytes.make(0),
  created: timeOrNull(container.CreatedAt),
});

const volumeItem = (
  volume: typeof DetailVolume.Type,
  containers: ReadonlyArray<Container>,
): VolumeItem => ({
  name: volume.Name,
  bytes: bytesOr(volume.Size),
  usedBy: containers
    .filter((one) => mounted(one).includes(volume.Name))
    .map((one) => ({ name: one.Names, running: one.State === "running" })),
  links: volume.Links,
});

const sum = (values: ReadonlyArray<number>) =>
  Bytes.make(values.reduce((total, value) => total + value, 0));

export const detailOf = (listed: DfDetail): Detail => {
  const containers = listed.Containers ?? [];
  const images = listed.Images ?? [];
  const idleDangling = images.filter((one) => isDangling(one) && one.Containers === 0);
  const cache = listed.BuildCache ?? [];
  return {
    images: images
      .filter((one) => !idleDangling.includes(one))
      .map((one) => imageItem(one, containers)),
    dangling: { count: idleDangling.length, bytes: sum(idleDangling.map((one) => one.UniqueSize)) },
    containers: containers
      .filter((one) => one.State !== "running")
      .map((one) => containerItem(one)),
    volumes: (listed.Volumes ?? []).map((one) => volumeItem(one, containers)),
    buildCache: {
      bytes: sum(cache.map((one) => one.Size)),
      records: cache.length,
      idle: cache.filter((one) => one.InUse === "false").length,
    },
  };
};

const decodeDetail = Schema.decodeUnknownOption(DfDetail);

// The detail of what `docker system df -v --format json` printed; null when
// it does not decode.
export const detailFrom = (printed: string): Detail | null =>
  Option.match(decodeDetail(printed), { onNone: () => null, onSome: detailOf });
