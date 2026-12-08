// CoreDevice's DeviceFS is another filesystem (an FSKit mount of a paired device's files): an
// Exclude claim, never walked, counted or acted on. Weaker than the residual's mount claim, so a
// mounted DeviceFS is "not on this disk" without a conflict, and an unmounted one is never sized.
import { join } from "node:path";
import { Effect } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { Claim, Evidence } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { Host } from "../../host.ts";
import { DriverId, RuleId } from "../../ids.ts";
import { claimOf, owner, under } from "../shared/claims.ts";
import { literalRuleClaims } from "../shared/ruleClaims.ts";
import { PLATFORMS } from "./deviceSupport.ts";
import { listSimulators } from "./simctl.ts";
import { listToolchains } from "./toolchains.ts";

export const ID = DriverId.make("xcode");

export const OWNERS = {
  developer: owner(ID, "developer", "Xcode and developer data"),
  derivedData: owner(ID, "derivedData", "Xcode DerivedData"),
  simulators: owner(ID, "simulators", "Simulators"),
  deviceSupport: owner(ID, "deviceSupport", "Device support files"),
  toolchains: owner(ID, "toolchains", "Swift toolchains"),
  deviceFS: owner(ID, "deviceFS", "Physical devices (not on this disk)"),
} as const;

export const DERIVED_DATA_RULE = RuleId.make("xcode-derived-data");
export const DEVICE_SUPPORT_RULE = RuleId.make("xcode-device-support");

export const developerOf = (home: AbsolutePath) => under(home, "Library/Developer");
export const derivedDataOf = (home: AbsolutePath) => under(developerOf(home), "Xcode/DerivedData");
const toolchainsOf = (home: AbsolutePath) => under(developerOf(home), "Toolchains");
export const supportRootOf = (home: AbsolutePath, platform: string) =>
  under(developerOf(home), "Xcode", `${platform} DeviceSupport`);

const SIMCTL = "xcrun simctl list devices --json";

const simctlSaid = (said: string): Evidence => ({ _tag: "ToolReported", command: SIMCTL, said });

// Each entry of `root` claimed for `who`, and the root itself.
const folderClaims = (root: AbsolutePath, who: Claim["owner"], evidence: Evidence) =>
  Effect.gen(function* () {
    const host = yield* Host;
    if (!(yield* host.exists(root))) return [];
    const names = yield* host.list(root);
    return [
      claimOf({ path: root, owner: who, evidence, facet: "Folder" }),
      ...names.map((name) =>
        claimOf({ path: under(root, name), owner: who, evidence, facet: "Item" }),
      ),
    ];
  });

const simulatorClaims = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const devices = yield* listSimulators;
    if (devices === null) return [];
    const root = under(developerOf(home), "CoreSimulator/Devices");
    const there = yield* (yield* Host).exists(root);
    return [
      ...(there
        ? [
            claimOf({
              path: root,
              owner: OWNERS.simulators,
              evidence: simctlSaid(root),
              facet: "Devices",
            }),
          ]
        : []),
      ...devices.map((device) =>
        claimOf({
          path: device.folder,
          owner: OWNERS.simulators,
          evidence: simctlSaid(device.udid),
          facet: device.state,
        }),
      ),
    ];
  });

const supportClaims = (home: AbsolutePath) =>
  Effect.forEach(PLATFORMS, (platform) =>
    folderClaims(supportRootOf(home, platform), OWNERS.deviceSupport, {
      _tag: "PathRule",
      rule: DEVICE_SUPPORT_RULE,
    }),
  ).pipe(Effect.map((found) => found.flat()));

const toolchainClaims = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const root = toolchainsOf(home);
    if (!(yield* (yield* Host).exists(root))) return [];
    const found = yield* listToolchains(root);
    const folder: Evidence = { _tag: "Name", name: root, source: "Toolchains" };
    return [
      claimOf({ path: root, owner: OWNERS.toolchains, evidence: folder, facet: "Folder" }),
      ...found.map((one) =>
        claimOf({
          path: one.path,
          owner: OWNERS.toolchains,
          evidence: { _tag: "Name", name: one.names[0] ?? one.path, source: "Info.plist" },
          facet: "Toolchain",
        }),
      ),
    ];
  });

const developerClaims = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const developer = developerOf(home);
    if (!(yield* host.exists(developer))) return [];
    const deviceFS = under(developer, "CoreDevice/DeviceFS");
    const rest = claimOf({
      path: developer,
      owner: OWNERS.developer,
      evidence: { _tag: "Name", name: "Developer", source: join("~", "Library/Developer") },
      facet: "Other",
      strength: "Heuristic",
    });
    if (!(yield* host.exists(deviceFS))) return [rest];
    const excluded = claimOf({
      path: deviceFS,
      owner: OWNERS.deviceFS,
      evidence: { _tag: "MountPoint", fsType: "devicefs" },
      facet: null,
      strength: "Rule",
      boundary: "Exclude",
    });
    return [rest, excluded];
  });

export const discover = (context: SurveyContext) =>
  Effect.all(
    [
      developerClaims(context.home),
      literalRuleClaims(context, ID),
      folderClaims(derivedDataOf(context.home), OWNERS.derivedData, {
        _tag: "PathRule",
        rule: DERIVED_DATA_RULE,
      }).pipe(Effect.map((found) => found.filter((claim) => claim.facet === "Item"))),
      simulatorClaims(context.home),
      supportClaims(context.home),
      toolchainClaims(context.home),
    ],
    { concurrency: 4 },
  ).pipe(Effect.map((found) => found.flat()));
