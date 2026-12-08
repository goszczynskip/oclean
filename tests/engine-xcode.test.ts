// The xcode driver over a made-up ~/Library/Developer: CoreDevice's DeviceFS
// is another filesystem, never sized and never acted on; a booted simulator
// is never deleted; device support keeps the newest two and every paired
// device's build; the toolchain in use (through a symlink too) is never
// offered; DerivedData goes per project while Xcode is idle; and verify stops
// on what changed since planning (a device booted, a folder grown).
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { AbsolutePath } from "../src/domain/primitives.ts";
import { residualDriver } from "../src/engine/drivers/residual/driver.ts";
import { supportVerdicts } from "../src/engine/drivers/xcode/deviceSupport.ts";
import { xcodeDriver } from "../src/engine/drivers/xcode/driver.ts";
import { resolveConfig } from "../src/domain/config.ts";
import { configFile } from "./support/world.ts";
import type { ActionProposal } from "../src/engine/action.ts";
import { modeOf as engineModeOf } from "../src/engine/modes.ts";
import { xcodeRules } from "../src/engine/rules/xcode.ts";
import { HOME, lib } from "./support/constants.ts";
import { checkGuards, anyTouches, type Sizes, surveyOf, verifyOn } from "./support/engineWorld.ts";
import { guardCoverage } from "./support/guardStops.ts";
import { fixture } from "./support/fixtures.ts";

const dev = (relative: string) => lib(`Developer/${relative}`);

const DEVICE_FS = dev("CoreDevice/DeviceFS");
const SIMS = dev("CoreSimulator/Devices");
const BOOTED = "AAAAAAAA-0000-4000-8000-000000000001";
const NEVER_USED = "AAAAAAAA-0000-4000-8000-000000000002";
const RUNTIME_GONE = "AAAAAAAA-0000-4000-8000-000000000003";
const SUPPORT = dev("Xcode/iOS DeviceSupport");
const TOOLCHAINS = dev("Toolchains");
const SWIFT = (name: string) => `${TOOLCHAINS}/${name}.xctoolchain`;

const MOUNT = `devices on ${DEVICE_FS} (devicefs, local, nodev, nosuid, fskit)\n`;

// swift-latest links to the 6.2 release.
const links = {
  [`${SWIFT("swift-latest")}/usr/bin/swift`]: `${SWIFT("swift-6.2-RELEASE")}/usr/bin/swift`,
  [SWIFT("swift-latest")]: SWIFT("swift-6.2-RELEASE"),
};

const answers = (extra: Record<string, string> = {}) => ({
  "xcrun simctl list devices --json": fixture("simctl/devices.json"),
  "xcrun simctl list runtimes --json": fixture("simctl/runtimes.json"),
  "xcrun devicectl list devices --quiet --json-output /dev/stdout":
    fixture("devicectl/devices.json"),
  "xcrun --find swift": `${SWIFT("swift-latest")}/usr/bin/swift\n`,
  mount: MOUNT,
  ...extra,
});

const supportNames = [
  "iPhone18,3 27.2.1 (24B156)",
  "iPhone18,3 27.2 (24B8117)",
  "iPhone18,3 26.2 (23C54)",
  "iPhone14,2 17.2 (21C62)",
  "iPhone14,2 16.4 (20E247)",
];

const folders = {
  [lib("Developer")]: ["Xcode", "CoreSimulator", "CoreDevice", "Toolchains"],
  [dev("CoreDevice")]: ["DeviceFS"],
  [DEVICE_FS]: ["device-AAAAAAAA.localized"],
  [dev("Xcode")]: ["DerivedData", "iOS DeviceSupport", "Archives"],
  [dev("Xcode/DerivedData")]: ["App-abc", "Lib-def"],
  [dev("Xcode/Archives")]: ["2026-01-01"],
  [SUPPORT]: supportNames,
  [dev("CoreSimulator")]: ["Devices", "Caches"],
  [SIMS]: [BOOTED, NEVER_USED, RUNTIME_GONE],
  [dev("CoreSimulator/Caches")]: ["dyld"],
  [TOOLCHAINS]: [
    "swift-6.1-RELEASE.xctoolchain",
    "swift-6.2-RELEASE.xctoolchain",
    "swift-latest.xctoolchain",
  ],
};

const sizes: Sizes = {
  [HOME]: 1_000_000,
  [lib("Developer")]: 400_000,
  // What `du` without -x would add through the mount.
  [DEVICE_FS]: 32_000_000,
  // Each folder holds what is claimed inside it, as du -x says.
  [SIMS]: 52_000,
  [dev("Xcode/DerivedData")]: 35_000,
  [SUPPORT]: 40_000,
  [TOOLCHAINS]: 30_000,
  [`${SIMS}/${BOOTED}`]: 40_000,
  [`${SIMS}/${NEVER_USED}`]: 2_000,
  [`${SIMS}/${RUNTIME_GONE}`]: 10_000,
  [dev("Xcode/DerivedData/App-abc")]: 30_000,
  [dev("Xcode/DerivedData/Lib-def")]: 5_000,
  [`${SUPPORT}/iPhone14,2 17.2 (21C62)`]: 20_000,
  [`${SUPPORT}/iPhone14,2 16.4 (20E247)`]: 20_000,
  [SWIFT("swift-6.1-RELEASE")]: 15_000,
  [SWIFT("swift-6.2-RELEASE")]: 15_000,
};

const run = async (extra: Record<string, string> = {}, asked: Array<AbsolutePath> = []) =>
  surveyOf({
    drivers: [xcodeDriver, residualDriver],
    rules: xcodeRules,
    host: { links, answers: answers(extra), folders },
    sizes,
    asked,
  });

const kinds = (found: Awaited<ReturnType<typeof run>>, kind: string) =>
  found.proposals.filter((one) => one.kind === kind);

describe("CoreDevice's DeviceFS", () => {
  test("mounted: excluded, never sized, never acted on, nothing counted for it", async () => {
    const asked: Array<AbsolutePath> = [];
    const found = await run({}, asked);
    assert.equal(found.map.claims.get(DEVICE_FS)?.boundary, "Exclude");
    assert.ok(!asked.some((path) => path === DEVICE_FS || path.startsWith(`${DEVICE_FS}/`)));
    assert.ok(!anyTouches(found.proposals, DEVICE_FS));
    assert.ok(
      !anyTouches(
        found.refused.map((one) => one.proposal),
        DEVICE_FS,
      ),
    );
    // Its tie with the residual's mount claim is no conflict: the mount wins.
    assert.deepEqual(
      found.map.conflicts.filter((one) => one.path === DEVICE_FS),
      [],
    );
    const counted = found.owned.reduce((sum, view) => sum + view.total.bytes, 0);
    assert.equal(counted, 1_000_000);
  });

  test("one note says why: the device's own filesystem, mounted by macOS", async () => {
    const found = await run();
    const notes = kinds(found, "DeviceFSNote");
    assert.equal(notes.length, 1);
    assert.equal(notes[0]?.effect._tag, "ReportOnly");
    assert.equal(notes[0]?.targets[0], lib("Developer"));
    assert.match(notes[0]?.why ?? "", /own filesystem, mounted by macOS/);
  });

  test("not mounted: still excluded, by the xcode driver", async () => {
    const found = await run({ mount: "" });
    const claim = found.map.claims.get(DEVICE_FS);
    assert.equal(claim?.boundary, "Exclude");
    assert.equal(claim?.owner.key, "deviceFS");
    assert.ok(!anyTouches(found.proposals, DEVICE_FS));
  });
});

describe("simulators", () => {
  test("only a shut down device whose runtime is gone is deleted, with simctl; never a booted one", async () => {
    const found = await run();
    const deletes = kinds(found, "DeleteSimulator");
    assert.deepEqual(
      deletes.map((one) => one.targets[0]),
      [`${SIMS}/${RUNTIME_GONE}`],
    );
    assert.deepEqual(deletes[0]?.effect, {
      _tag: "ToolCommand",
      argv: ["xcrun", "simctl", "delete", RUNTIME_GONE],
      cwd: null,
    });
    assert.equal(found.map.claims.get(`${SIMS}/${BOOTED}` as AbsolutePath)?.facet, "Booted");
  });

  test("a booted device is never proposed, even with its runtime gone", async () => {
    const list = JSON.parse(fixture("simctl/devices.json")) as {
      devices: Record<string, Array<{ state: string; isAvailable: boolean }>>;
    };
    for (const devices of Object.values(list.devices)) {
      for (const device of devices) {
        device.state = "Booted";
        device.isAvailable = false;
      }
    }
    const found = await run({ "xcrun simctl list devices --json": JSON.stringify(list) });
    assert.deepEqual(kinds(found, "DeleteSimulator"), []);
  });

  test("without simctl nothing about simulators is claimed or proposed", async () => {
    const found = await run({
      "xcrun simctl list devices --json": "not json",
    });
    assert.equal(found.map.claims.get(`${SIMS}/${BOOTED}` as AbsolutePath), undefined);
    assert.deepEqual(kinds(found, "DeleteSimulator"), []);
  });

  test("a device booted since it was planned is not deleted", async () => {
    const found = await run();
    const [deletion] = kinds(found, "DeleteSimulator");
    assert.ok(deletion);
    const list = fixture("simctl/devices.json").replace(
      /("udid" : "AAAAAAAA-0000-4000-8000-000000000003",[\s\S]*?"state" : )"Shutdown"/,
      '$1"Booted"',
    );
    const world = {
      host: { links, answers: answers({ "xcrun simctl list devices --json": list }), folders },
      sizes,
    };
    const verdict = await verifyOn(xcodeDriver, deletion, found.map, world);
    assert.deepEqual(verdict, { _tag: "Stop", reasons: ["it is not shut down (Booted)"] });
  });
});

// A shut down device on an installed runtime, unused since 2033-01-01 (NOW is
// 2033-05-18): due.
const withIdleDevice = () => {
  const list = JSON.parse(fixture("simctl/devices.json")) as {
    devices: Record<string, Array<Record<string, unknown>>>;
  };
  const runtime = list.devices["com.apple.CoreSimulator.SimRuntime.iOS-26-2"];
  for (const device of runtime ?? []) {
    if (device["udid"] === NEVER_USED) device["lastUsedAt"] = "2033-01-01T00:00:00Z";
  }
  return JSON.stringify(list);
};

const modeOf = (one: ActionProposal | undefined) =>
  one === undefined ? undefined : engineModeOf(one);

const idle = (found: Awaited<ReturnType<typeof surveyOf>>) =>
  kinds(found, "EraseSimulator").map((one) => one.targets[0]);

describe("simulators: erase by default, delete as the deeper choice", () => {
  test("a big idle device: erase is the default, delete the deeper alternative of it", async () => {
    const found = await surveyOf({
      drivers: [xcodeDriver],
      rules: xcodeRules,
      host: {
        links,
        answers: answers({ "xcrun simctl list devices --json": withIdleDevice() }),
        folders,
      },
      sizes: { ...sizes, [`${SIMS}/${NEVER_USED}`]: 600_000_000, [SIMS]: 610_052_000 },
    });
    const target = `${SIMS}/${NEVER_USED}`;
    const [erase] = kinds(found, "EraseSimulator");
    const deletion = kinds(found, "DeleteSimulator").find((one) => one.targets[0] === target);
    assert.equal(erase?.targets[0], target);
    assert.deepEqual(erase?.effect, {
      _tag: "ToolCommand",
      argv: ["xcrun", "simctl", "erase", NEVER_USED],
      cwd: null,
    });
    assert.equal(modeOf(erase), "Default");
    assert.equal(modeOf(deletion), "Deeper");
    assert.equal(deletion?.alternativeOf, erase?.id);
    assert.equal(deletion?.risk, "High");
  });

  test("a small idle device frees nothing by erasing: delete is its only choice, never ticked", async () => {
    const found = await surveyOf({
      drivers: [xcodeDriver],
      rules: xcodeRules,
      host: {
        links,
        answers: answers({ "xcrun simctl list devices --json": withIdleDevice() }),
        folders,
      },
      sizes,
    });
    assert.deepEqual(kinds(found, "EraseSimulator"), []);
    const deletion = kinds(found, "DeleteSimulator").find(
      (one) => one.targets[0] === `${SIMS}/${NEVER_USED}`,
    );
    assert.equal(modeOf(deletion), "Default");
    assert.equal(deletion?.preselect, false);
    assert.equal(deletion?.risk, "High");
  });

  test("xcode.simulator_days from config.json decides which devices are idle", async () => {
    const world = () => ({
      host: {
        links,
        answers: answers({ "xcrun simctl list devices --json": withIdleDevice() }),
        folders,
      },
      sizes: { ...sizes, [`${SIMS}/${NEVER_USED}`]: 600_000_000, [SIMS]: 610_052_000 },
    });
    // Last used 2033-01-01: idle for 30 days, not for 800.
    const patient = resolveConfig({ ...configFile, xcode: { simulator_days: 800 } }, HOME);
    assert.deepEqual(
      idle(
        await surveyOf({ drivers: [xcodeDriver], rules: xcodeRules, ...world(), config: patient }),
      ),
      [],
    );
    const eager = resolveConfig({ ...configFile, xcode: { simulator_days: 30 } }, HOME);
    assert.deepEqual(
      idle(
        await surveyOf({ drivers: [xcodeDriver], rules: xcodeRules, ...world(), config: eager }),
      ),
      [`${SIMS}/${NEVER_USED}`],
    );
  });

  test("a device whose runtime is gone is deleted by default: it cannot boot again", async () => {
    const found = await run();
    const [deletion] = kinds(found, "DeleteSimulator");
    assert.equal(deletion?.targets[0], `${SIMS}/${RUNTIME_GONE}`);
    assert.equal(modeOf(deletion), "Default");
  });
});

describe("device support", () => {
  test("the newest two and every paired device's build stay; older ones go while Xcode is idle", async () => {
    const found = await run();
    const trashed = kinds(found, "TrashDeviceSupport").map((one) => one.targets[0]);
    assert.deepEqual(trashed.toSorted(), [
      `${SUPPORT}/iPhone14,2 16.4 (20E247)`,
      `${SUPPORT}/iPhone14,2 17.2 (21C62)`,
    ]);
    const guards = kinds(found, "TrashDeviceSupport")[0]?.guards ?? [];
    assert.ok(
      guards.some((guard) => guard._tag === "ProcessNotRunning" && guard.names.includes("Xcode")),
    );
  });

  test("when devicectl cannot tell which devices are paired, every folder stays", async () => {
    const found = await run({
      "xcrun devicectl list devices --quiet --json-output /dev/stdout": "{}",
    });
    assert.deepEqual(kinds(found, "TrashDeviceSupport"), []);
    const verdicts = supportVerdicts(supportNames, null);
    assert.ok([...verdicts.values()].every((verdict) => verdict._tag === "Keep"));
  });
});

describe("Swift toolchains", () => {
  test("the one in use, reached through swift-latest, is never offered; another one is", async () => {
    const found = await run();
    const offered = kinds(found, "TrashToolchain");
    assert.deepEqual(
      offered.map((one) => one.targets[0]),
      [SWIFT("swift-6.1-RELEASE")],
    );
    assert.ok(
      offered[0]?.guards.some(
        (guard) => guard._tag === "ProcessNotRunning" && guard.names.includes("Xcode"),
      ),
    );
  });

  test("$TOOLCHAINS naming a toolchain's bundle id keeps it", async () => {
    const plist = JSON.stringify({ CFBundleIdentifier: "org.swift.610", Aliases: ["swift"] });
    const found = await surveyOf({
      drivers: [xcodeDriver],
      rules: xcodeRules,
      host: {
        env: { TOOLCHAINS: "org.swift.610" },
        links,
        answers: answers({
          [`plutil -convert json -o - ${SWIFT("swift-6.1-RELEASE")}/Info.plist`]: plist,
        }),
        folders,
      },
      sizes,
    });
    assert.deepEqual(kinds(found, "TrashToolchain"), []);
  });

  test("when xcrun does not say which swift runs, none is offered", async () => {
    const world = { host: { answers: { mount: MOUNT }, folders }, sizes };
    const found = await surveyOf({ drivers: [xcodeDriver], rules: xcodeRules, ...world });
    assert.deepEqual(kinds(found, "TrashToolchain"), []);
  });
});

describe("DerivedData, caches and archives", () => {
  test("each project goes alone, while Xcode is idle; Archives are only reported", async () => {
    const found = await run();
    const projects = kinds(found, "TrashDerivedData");
    assert.deepEqual(projects.map((one) => one.targets[0]).toSorted(), [
      dev("Xcode/DerivedData/App-abc"),
      dev("Xcode/DerivedData/Lib-def"),
    ]);
    assert.deepEqual(
      kinds(found, "TrashContents").map((one) => one.targets[0]),
      [dev("CoreSimulator/Caches")],
    );
    const caches = kinds(found, "TrashContents")[0]?.guards.map((guard) => guard._tag) ?? [];
    assert.ok(caches.includes("NoBootedSimulator"));
    const [archives] = kinds(found, "Report");
    assert.equal(archives?.effect._tag, "ReportOnly");
    assert.equal(archives?.targets[0], dev("Xcode/Archives"));
  });

  test("a folder grown well beyond what was planned stays", async () => {
    const found = await run();
    const project = kinds(found, "TrashDerivedData").find(
      (one) => one.targets[0] === dev("Xcode/DerivedData/App-abc"),
    );
    assert.ok(project);
    const grown = { ...sizes, [dev("Xcode/DerivedData/App-abc")]: 900_000_000 };
    const world = { host: { links, answers: answers(), folders }, sizes: grown };
    const verdict = await verifyOn(xcodeDriver, project, found.map, world);
    assert.equal(verdict._tag, "Stop");
    assert.match(verdict._tag === "Stop" ? (verdict.reasons[0] ?? "") : "", /more than the/);
  });
});

describe("law GD1: every guard the driver plans stops its step", () => {
  const coverage = guardCoverage(xcodeDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    await checkGuards(coverage, {
      drivers: [xcodeDriver, residualDriver],
      rules: xcodeRules,
      host: { links, answers: answers(), folders },
      sizes,
    });
    // A big idle device: erased by default.
    await checkGuards(coverage, {
      drivers: [xcodeDriver],
      rules: xcodeRules,
      host: {
        links,
        answers: answers({ "xcrun simctl list devices --json": withIdleDevice() }),
        folders,
      },
      sizes: { ...sizes, [`${SIMS}/${NEVER_USED}`]: 600_000_000, [SIMS]: 610_052_000 },
    });
  });
});
