// `docker context ls --format json` prints one object per line, or an array on older CLIs; colima
// and limactl one object per line; podman arrays.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Option, Schema } from "effect";
import { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";

export const ContextRow = Schema.Struct({
  Name: Schema.String,
  DockerEndpoint: Schema.String,
});
export type ContextRow = typeof ContextRow.Type;

export const ColimaRow = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  runtime: Schema.optionalKey(Schema.String),
});
export type ColimaRow = typeof ColimaRow.Type;

export const LimaRow = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  dir: AbsolutePath,
});
export type LimaRow = typeof LimaRow.Type;

export const PodmanMachine = Schema.Struct({
  Name: Schema.String,
  Running: Schema.Boolean,
  LastUp: Schema.optionalKey(Schema.String),
  VMType: Schema.optionalKey(Schema.String),
});
export type PodmanMachine = typeof PodmanMachine.Type;

export const PodmanConnection = Schema.Struct({ Name: Schema.String, URI: Schema.String });
export type PodmanConnection = typeof PodmanConnection.Type;

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

// Rows printed one JSON object per line, or as one JSON array; a row that
// does not decode is left out, so one odd entry does not hide the others.
export const rowsOf = <A>(schema: Schema.Codec<A, unknown>, text: string): ReadonlyArray<A> => {
  const decode = Schema.decodeUnknownOption(schema);
  const whole = Schema.decodeOption(Schema.fromJsonString(Schema.Array(Schema.Unknown)))(
    text.trim(),
  );
  const raw = Option.isSome(whole)
    ? whole.value
    : lines(text).flatMap((line) =>
        Option.toArray(Schema.decodeOption(Schema.fromJsonString(Schema.Unknown))(line)),
      );
  return raw.flatMap((row) => Option.toArray(decode(row)));
};

// Podman marks the default machine with a trailing "*" on older versions.
export const machineName = (name: string) => name.replace(/\*$/, "");

// "2024-10-07T14:33:20.123+02:00"; podman writes year 1 for "never".
export const startedAt = (text: string | undefined): EpochSeconds | null => {
  if (text === undefined) return null;
  const millis = Date.parse(text);
  return Number.isFinite(millis) && millis > 0
    ? EpochSeconds.make(Math.floor(millis / 1000))
    : null;
};

export const isRunning = (status: string) => status.toLowerCase() === "running";
