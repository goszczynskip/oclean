// One folder per device OS build Xcode prepared for debugging, 2–5 GB each. As Mole does, the newest
// two per platform are kept, and any build a paired device runs (`xcrun devicectl list devices`);
// when devicectl cannot tell, every folder is kept. Xcode copies a folder again when such a device
// connects.
import { Effect, Option, Schema } from "effect";
import { Host } from "../../host.ts";

// Mole's MOLE_XCODE_DEVICE_SUPPORT_KEEP.
const KEEP_NEWEST = 2;

export const PLATFORMS = ["iOS", "watchOS", "tvOS", "visionOS", "xrOS", "macOS"] as const;

// The build in a folder's name: "iPhone14,2 17.2 (21C62)" and "17.2 (21C62)"
// both name 21C62; null when the name has none.
const buildOf = (name: string): string | null => {
  const open = name.lastIndexOf("(");
  if (open === -1 || !name.endsWith(")")) return null;
  const build = name.slice(open + 1, -1).trim();
  return build === "" ? null : build;
};

// The OS version in a folder's name, as numbers: "iPhone14,2 17.2 (21C62)" →
// [17, 2]; [] when there is none.
const osVersionOf = (name: string): ReadonlyArray<number> => {
  const open = name.lastIndexOf("(");
  const head = (open === -1 ? name : name.slice(0, open)).trim();
  const word = head.split(/\s+/).at(-1) ?? "";
  return /^\d+(\.\d+)*$/.test(word) ? word.split(".").map(Number) : [];
};

// Newest first; a name without a version last.
const newestFirst = (a: string, b: string) => {
  const [left, right] = [osVersionOf(a), osVersionOf(b)];
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const order = (right[at] ?? -1) - (left[at] ?? -1);
    if (order !== 0) return order;
  }
  return a.localeCompare(b);
};

type SupportVerdict =
  | { readonly _tag: "Trash"; readonly build: string }
  | { readonly _tag: "Keep"; readonly reason: string };

// What to do with each folder of one platform, by name.
export const supportVerdicts = (
  names: ReadonlyArray<string>,
  paired: ReadonlySet<string> | null,
): ReadonlyMap<string, SupportVerdict> => {
  const newest = new Set(names.toSorted(newestFirst).slice(0, KEEP_NEWEST));
  return new Map(
    names.map((name): [string, SupportVerdict] => {
      const build = buildOf(name);
      if (build === null) return [name, { _tag: "Keep", reason: "not a device build's folder" }];
      if (newest.has(name)) return [name, { _tag: "Keep", reason: "one of the newest two" }];
      if (paired === null) return [name, { _tag: "Keep", reason: "paired devices unknown" }];
      if (paired.has(build)) {
        return [name, { _tag: "Keep", reason: "a paired device runs this build" }];
      }
      return [name, { _tag: "Trash", build }];
    }),
  );
};

const DeviceRecord = Schema.Struct({
  deviceProperties: Schema.optionalKey(
    Schema.Struct({ osBuildUpdate: Schema.optionalKey(Schema.String) }),
  ),
});

export const DeviceList = Schema.fromJsonString(
  Schema.Struct({ result: Schema.Struct({ devices: Schema.Array(DeviceRecord) }) }),
);

// The OS builds paired devices run.
const pairedBuilds = (list: typeof DeviceList.Type): ReadonlySet<string> =>
  new Set(
    list.result.devices.flatMap((device) => {
      const build = device.deviceProperties?.osBuildUpdate;
      return build === undefined ? [] : [build];
    }),
  );

// devicectl writes its JSON to a file; /dev/stdout is the output itself.
// Null when it cannot tell.
export const listPairedBuilds = Effect.gen(function* () {
  const said = yield* (yield* Host)
    .run(["xcrun", "devicectl", "list", "devices", "--quiet", "--json-output", "/dev/stdout"])
    .pipe(Effect.option);
  if (Option.isNone(said)) return null;
  const list = yield* Schema.decodeEffect(DeviceList)(said.value).pipe(Effect.option);
  return Option.isSome(list) ? pairedBuilds(list.value) : null;
});
