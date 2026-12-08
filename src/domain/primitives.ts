// No Node here: the plugin's window decodes these too.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";

// What POSIX `normalize` leaves alone, from the root: every segment is a name,
// none empty (`//`), `.` or `..`; no trailing slash but the root's.
const isNormalAbsolute = (text: string) =>
  text === "/" ||
  (text.startsWith("/") &&
    text
      .slice(1)
      .split("/")
      .every((segment) => segment !== "" && segment !== "." && segment !== ".."));

// An absolute, normalised filesystem path without a trailing slash.
export const AbsolutePath = Schema.String.check(
  Schema.makeFilter(isNormalAbsolute, { expected: "an absolute, normalised path" }),
).pipe(Schema.brand("AbsolutePath"));
export type AbsolutePath = typeof AbsolutePath.Type;

export const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

// Seconds since the Unix epoch.
export const EpochSeconds = NonNegativeInt.pipe(Schema.brand("EpochSeconds"));
export type EpochSeconds = typeof EpochSeconds.Type;

export const Bytes = NonNegativeInt.pipe(Schema.brand("Bytes"));
export type Bytes = typeof Bytes.Type;

export const RunId = PositiveInt.pipe(Schema.brand("RunId"));
export type RunId = typeof RunId.Type;

// A step's number within its run, shown as `s3`.
export const StepNo = PositiveInt.pipe(Schema.brand("StepNo"));
export type StepNo = typeof StepNo.Type;

export const CommitSha = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}$/, { expected: "a full commit SHA" }),
).pipe(Schema.brand("CommitSha"));
export type CommitSha = typeof CommitSha.Type;

export const Sha256Hex = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/, { expected: "a SHA-256 in hex" }),
).pipe(Schema.brand("Sha256Hex"));
export type Sha256Hex = typeof Sha256Hex.Type;

// An app's identity: its CFBundleIdentifier, such as com.figma.Desktop. It
// survives moving or renaming the bundle; a display name such as "Figma" is not
// one, nor is a bundle's file name such as "Figma.app". A longer id may end in
// "app" (com.tauri.app): real apps declare such ids.
const isBundleId = (text: string) =>
  /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(text) && !/^[^.]+\.app$/i.test(text);

export const BundleId = Schema.String.check(
  Schema.makeFilter(isBundleId, { expected: "a bundle identifier such as com.figma.Desktop" }),
).pipe(Schema.brand("BundleId"));
export type BundleId = typeof BundleId.Type;

// A pull request's number on its code host.
export const PrNumber = PositiveInt.pipe(Schema.brand("PrNumber"));
export type PrNumber = typeof PrNumber.Type;

// A whole number of days, such as an age threshold.
export const DayCount = NonNegativeInt.pipe(Schema.brand("DayCount"));
export type DayCount = typeof DayCount.Type;

// A version of config.json as the store recorded it.
export const ConfigRevisionId = PositiveInt.pipe(Schema.brand("ConfigRevisionId"));
export type ConfigRevisionId = typeof ConfigRevisionId.Type;

// A measurement of the disk as the store recorded it.
export const MeasureSnapshotId = PositiveInt.pipe(Schema.brand("MeasureSnapshotId"));
export type MeasureSnapshotId = typeof MeasureSnapshotId.Type;

// An OpenCode session id.
export const SessionId = Schema.String.check(
  Schema.isPattern(/^ses_[A-Za-z0-9]+$/, { expected: "an OpenCode session id (ses_…)" }),
).pipe(Schema.brand("SessionId"));
export type SessionId = typeof SessionId.Type;

// How runs and steps are written on the command line and in output.
export const RunRef = Schema.String.check(
  Schema.isPattern(/^r[1-9][0-9]*$/, { expected: "a run id such as r12" }),
);
export const StepRef = Schema.String.check(
  Schema.isPattern(/^s[1-9][0-9]*$/, { expected: "a step id such as s3" }),
);

export const runRef = (id: RunId) => `r${id}`;
export const stepRef = (no: StepNo) => `s${no}`;
export const runIdOf = (ref: string) => RunId.make(Number(ref.slice(1)));
export const stepNoOf = (ref: string) => StepNo.make(Number(ref.slice(1)));

export const DAY_SECONDS = 86_400;
