// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12. Paths, guards and regeneration semantics come
// from Mole's lib/clean/app_caches.sh, dev.sh and user.sh; the format and the
// selection are ours.
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { GuardTemplate, PathRule, RuleOwner } from "../rule.ts";

const xcode = (key: string, label: string): RuleOwner => ({
  _tag: "Tool",
  driver: DriverId.make("xcode"),
  key: OwnerKey.make(key),
  label,
});

const rule = (fields: Omit<PathRule, "id"> & { readonly id: string }): PathRule => ({
  ...fields,
  id: RuleId.make(fields.id),
});

const trashContents = { _tag: "TrashContents" } as const;
const xcodeIdle: GuardTemplate = { _tag: "XcodeIdle" };
// Mole's simulator idle: no Simulator or simctl, and no booted device.
const simulatorIdle: ReadonlyArray<GuardTemplate> = [
  xcodeIdle,
  { _tag: "ToolNotRunning", names: ["Simulator", "simctl"] },
  { _tag: "NoBootedSimulator" },
];

export const xcodeRules: ReadonlyArray<PathRule> = [
  rule({
    id: "xcode-derived-data",
    owner: xcode("derivedData", "Xcode DerivedData"),
    pattern: "~/Library/Developer/Xcode/DerivedData",
    kind: "BuildProducts",
    regenerates: "Rebuilt",
    risk: "Low",
    guards: [xcodeIdle],
    action: trashContents,
    source: "mole:lib/clean/app_caches.sh:215",
  }),
  rule({
    id: "coresimulator-caches",
    owner: xcode("simulatorCaches", "Simulator caches"),
    pattern: "~/Library/Developer/CoreSimulator/Caches",
    kind: "Cache",
    regenerates: "Rebuilt",
    risk: "Low",
    guards: simulatorIdle,
    action: trashContents,
    source: "mole:lib/clean/app_caches.sh:399",
  }),
  rule({
    id: "coresimulator-logs",
    owner: xcode("simulatorLogs", "Simulator logs"),
    pattern: "~/Library/Logs/CoreSimulator",
    kind: "Logs",
    regenerates: "Rebuilt",
    risk: "Low",
    guards: simulatorIdle,
    action: trashContents,
    source: "mole:lib/clean/app_caches.sh:453",
  }),
  rule({
    id: "xcode-products",
    owner: xcode("products", "Xcode build products"),
    pattern: "~/Library/Developer/Xcode/Products",
    kind: "BuildProducts",
    regenerates: "Rebuilt",
    risk: "Low",
    guards: [xcodeIdle],
    action: trashContents,
    source: "mole:lib/clean/app_caches.sh:518",
  }),
  rule({
    id: "xcode-ib-support",
    owner: xcode("ibSupport", "Interface Builder cache"),
    pattern: "~/Library/Developer/Xcode/UserData/IB Support",
    kind: "Cache",
    regenerates: "Rebuilt",
    risk: "Low",
    guards: [xcodeIdle],
    action: trashContents,
    source: "mole:lib/clean/dev.sh:3274",
  }),
  rule({
    id: "xctest-devices",
    owner: xcode("xctestDevices", "XCTest devices"),
    pattern: "~/Library/Developer/XCTestDevices",
    kind: "Temp",
    regenerates: "Rebuilt",
    risk: "Low",
    guards: [xcodeIdle, { _tag: "ToolNotRunning", names: ["xctest", "XCTRunner", "xcodebuild"] }],
    action: trashContents,
    source: "mole:lib/clean/dev.sh:2189",
  }),
  rule({
    id: "xcode-device-support",
    owner: xcode("deviceSupport", "Device support files"),
    // One folder per device OS build: "iPhone14,2 17.2 (21C62)".
    pattern: "~/Library/Developer/Xcode/* DeviceSupport/*",
    kind: "Cache",
    regenerates: "Redownloaded",
    risk: "Low",
    guards: [xcodeIdle],
    action: { _tag: "ReportOnly", hint: "Xcode copies it again when such a device connects." },
    source: "mole:lib/clean/dev.sh:2386",
  }),
  rule({
    id: "xcode-archives",
    owner: xcode("archives", "Xcode Archives"),
    pattern: "~/Library/Developer/Xcode/Archives",
    kind: "BuildProducts",
    regenerates: "Lost",
    risk: "High",
    guards: [],
    action: {
      _tag: "ReportOnly",
      hint: "Your builds for distribution: delete old ones in Xcode → Window → Organizer.",
    },
    source: "mole:lib/clean/user.sh:3515",
  }),
];
