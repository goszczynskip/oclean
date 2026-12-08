// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { dirname } from "node:path";
import { Effect, Option, Schema, SchemaGetter } from "effect";
import { AbsolutePath, DAY_SECONDS, EpochSeconds } from "../../../domain/primitives.ts";
import type { SurveyContext } from "../../driver.ts";
import { Host } from "../../host.ts";
import { DEFAULT_SIMULATOR_DAYS } from "./section.ts";

// "2026-11-30T18:10:08Z"
const IsoTime = Schema.String.pipe(
  Schema.decodeTo(EpochSeconds, {
    decode: SchemaGetter.transform((text: string) => Math.floor(Date.parse(text) / 1000)),
    encode: SchemaGetter.transform((seconds: number) => new Date(seconds * 1000).toISOString()),
  }),
);

const Device = Schema.Struct({
  udid: Schema.String.check(Schema.isMinLength(1)),
  name: Schema.String,
  state: Schema.String,
  isAvailable: Schema.Boolean,
  dataPath: AbsolutePath,
  // Missing for a device never booted, and on older Xcodes.
  lastUsedAt: Schema.optionalKey(IsoTime),
});

export const DeviceList = Schema.fromJsonString(
  Schema.Struct({ devices: Schema.Record(Schema.String, Schema.Array(Device)) }),
);
export type DeviceList = typeof DeviceList.Type;

const RuntimeList = Schema.fromJsonString(
  Schema.Struct({
    runtimes: Schema.Array(Schema.Struct({ identifier: Schema.String, name: Schema.String })),
  }),
);
type RuntimeList = typeof RuntimeList.Type;

export interface Simulator {
  readonly udid: string;
  readonly name: string;
  readonly runtime: string;
  // "Shutdown", "Booted", "Booting", …: only a shut down device is deleted.
  readonly state: string;
  // The device's folder (Devices/<udid>).
  readonly folder: AbsolutePath;
  readonly lastUsedAt: EpochSeconds | null;
  // Its runtime is no longer installed.
  readonly unavailable: boolean;
}

// "com.apple.CoreSimulator.SimRuntime.iOS-17-5" → "iOS 17.5", for a runtime
// that is no longer installed and so has no name of its own.
const runtimeNameFromId = (identifier: string): string => {
  const last = identifier.slice(identifier.lastIndexOf(".") + 1);
  const [platform, ...version] = last.split("-");
  return version.length === 0 ? last : `${platform} ${version.join(".")}`;
};

const simulatorsOf = (list: DeviceList, runtimes: RuntimeList): ReadonlyArray<Simulator> => {
  const names = new Map(runtimes.runtimes.map((runtime) => [runtime.identifier, runtime.name]));
  return Object.entries(list.devices).flatMap(([runtime, devices]) =>
    devices.map((device) => ({
      udid: device.udid,
      name: device.name,
      runtime: names.get(runtime) ?? runtimeNameFromId(runtime),
      state: device.state,
      folder: AbsolutePath.make(dirname(device.dataPath)),
      lastUsedAt: device.lastUsedAt ?? null,
      unavailable: !device.isAvailable,
    })),
  );
};

// Without the owner's config (tests): the default xcode.simulator_days.
const SIMULATOR_DAYS = DEFAULT_SIMULATOR_DAYS;

// The owner's xcode.simulator_days, from the config in force.
export const simulatorDaysIn = (context: SurveyContext) =>
  context.config === undefined ? SIMULATOR_DAYS : context.config.xcode.simulatorAge / DAY_SECONDS;

// Whether a device may be deleted: shut down, and its runtime gone or not used
// for `days`. A device that never said when it was used is kept.
export const simulatorDue = (device: Simulator, now: EpochSeconds, days = SIMULATOR_DAYS) => {
  if (device.state !== "Shutdown") return false;
  if (device.unavailable) return true;
  return device.lastUsedAt !== null && device.lastUsedAt < now - days * DAY_SECONDS;
};

const decoded = <S extends Schema.Codec<unknown, string>>(schema: S, text: string) =>
  Schema.decodeEffect(schema)(text).pipe(Effect.option, Effect.map(Option.getOrNull));

// The devices simctl lists; null when it does not answer (no Xcode, or no
// command line tools), so nothing about simulators is claimed or proposed.
export const listSimulators = Effect.gen(function* () {
  const host = yield* Host;
  const devices = yield* host
    .run(["xcrun", "simctl", "list", "devices", "--json"])
    .pipe(Effect.option);
  const runtimes = yield* host
    .run(["xcrun", "simctl", "list", "runtimes", "--json"])
    .pipe(Effect.option);
  if (Option.isNone(devices) || Option.isNone(runtimes)) return null;
  const list = yield* decoded(DeviceList, devices.value);
  const names = yield* decoded(RuntimeList, runtimes.value);
  return list === null || names === null ? null : simulatorsOf(list, names);
});
