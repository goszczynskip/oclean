// A whole survey over a made-up home folder, with the four example drivers:
// each byte has one owner; an app's caches and its uninstall are two actions
// on one owner (never counted twice); pnpm's old store version goes to the
// Trash while the current one is pruned by pnpm; a removed app's cache is a
// leftover; cloud folders get notices and nothing that deletes; and the
// residual keeps exactly what nobody claimed, listing its biggest folders.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { AbsolutePath, BundleId, Bytes } from "../src/domain/primitives.ts";
import { knownBytes } from "../src/engine/action.ts";
import {
  AppInventory,
  type InstalledBundle,
} from "../src/engine/drivers/appFootprint/inventory.ts";
import { appFootprintDriver } from "../src/engine/drivers/appFootprint/driver.ts";
import { cloudDriver } from "../src/engine/drivers/cloud/driver.ts";
import { packageManagersDriver } from "../src/engine/drivers/packageManagers/driver.ts";
import { residualDriver } from "../src/engine/drivers/residual/driver.ts";
import { survey } from "../src/engine/engine.ts";
import { Host } from "../src/engine/host.ts";
import { Drivers } from "../src/engine/registry.ts";
import { pathRules } from "../src/engine/rules/pathRules.ts";
import { type Sized, Walker } from "../src/engine/walker.ts";
import { noEvictor, noReposEnv } from "./support/engine.ts";
import { guardCoverage, onLayer } from "./support/guardStops.ts";
import { at, HOME, lib, NOW } from "./support/constants.ts";
import { localTable } from "../src/system/Places.ts";

const slackApp = AbsolutePath.make("/Applications/Slack.app");
const slackBundle: InstalledBundle = {
  bundleId: BundleId.make("com.tinyspeck.slackmacgap"),
  path: slackApp,
  kind: "app",
  parent: null,
  name: "Slack",
  displayName: "Slack",
  executable: "Slack",
  teamId: null,
  appGroups: [],
  store: "direct",
  electronName: "slack",
};
const slackHelper: InstalledBundle = {
  ...slackBundle,
  bundleId: BundleId.make("com.tinyspeck.slackmacgap.helper"),
  path: AbsolutePath.make(`${slackApp}/Contents/Frameworks/Slack Helper.app`),
  kind: "helper",
  parent: slackBundle.bundleId,
};

const sizes: ReadonlyArray<readonly [AbsolutePath, number]> = [
  [HOME, 100_000],
  [slackApp, 1_000],
  [lib("Caches/com.tinyspeck.slackmacgap"), 3_000],
  [lib("Application Support/Slack"), 5_000],
  [lib("Application Support/Slack/Cache"), 2_000],
  [lib("Caches/com.vendor.gone"), 500],
  [lib("pnpm/store/v3"), 4_000],
  [lib("pnpm/store/v10"), 6_000],
  [lib("CloudStorage/OneDrive-Acme"), 7_000],
  [lib("CloudStorage/OneDrive-OneDrive-Acme"), 7_000],
  // npm's folder holds nothing besides its cache.
  [at(".npm"), 800],
  [at(".npm/_cacache"), 800],
  [at("Movies"), 20_000],
];

const world = Layer.mergeAll(
  Drivers.listed([cloudDriver, packageManagersDriver, appFootprintDriver, residualDriver]),
  noReposEnv,
  noEvictor,
  Walker.fixed(
    new Map(
      sizes.map(([path, bytes]): [AbsolutePath, Sized] => [
        path,
        { _tag: "Measured", bytes: Bytes.make(bytes), complete: true },
      ]),
    ),
  ),
  AppInventory.fixed({ bundles: [slackBundle, slackHelper], complete: true }),
  Host.fixed({
    home: HOME,
    answers: { "pnpm store path": `${lib("pnpm/store/v10")}\n` },
    // The data volume, and CoreDevice's DeviceFS mounted in the home folder.
    table: {
      ...localTable(HOME),
      mounts: [
        ...localTable(HOME).mounts,
        {
          device: "/dev/disk3s5",
          path: AbsolutePath.make("/System/Volumes/Data"),
          fsType: "apfs",
          flags: ["local"],
        },
        {
          device: "devices",
          path: lib("Developer/CoreDevice/DeviceFS"),
          fsType: "devicefs",
          flags: ["local"],
        },
      ],
    },
    folders: {
      [lib("Caches")]: ["com.tinyspeck.slackmacgap", "com.vendor.gone", "com.apple.Safari"],
      [lib("Application Support")]: ["Slack"],
      [lib("Application Support/Slack")]: ["Cache", "Local Storage"],
      [lib("Application Support/Slack/Cache")]: ["data_0"],
      [lib("pnpm/store")]: ["v3", "v10"],
      [lib("CloudStorage")]: ["OneDrive-Acme", "OneDrive-OneDrive-Acme"],
      [at(".npm/_cacache")]: ["index-v5"],
    },
  }),
);

const surveyed = Effect.runPromise(
  survey({ now: NOW, home: HOME, running: [], rules: pathRules }).pipe(Effect.provide(world)),
);

const ownerTotal = async (driver: string, key: string) =>
  (await surveyed).owned.find((view) => view.owner.driver === driver && view.owner.key === key)
    ?.total.bytes;

const proposed = async (kind: string, key?: string) =>
  (await surveyed).proposals.filter(
    (one) => one.kind === kind && (key === undefined || one.owner.key === key),
  );

describe("survey", () => {
  test("every byte of the home folder is counted once, across all owners", async () => {
    const { owned } = await surveyed;
    const inHome = owned
      .flatMap((view) => view.claims)
      .filter(({ claim }) => claim.path.startsWith(HOME));
    assert.equal(
      inHome.reduce((sum, one) => sum + one.own.bytes, 0),
      100_000,
    );
  });

  test("an app owns its bundle, its folders and the caches rules name inside them", async () => {
    assert.equal(await ownerTotal("appFootprint", "com.tinyspeck.slackmacgap"), 9_000);
  });

  test("clearing an app's caches and uninstalling it are two actions on one owner", async () => {
    const [caches] = await proposed("ClearCaches", "com.tinyspeck.slackmacgap");
    const [uninstall] = await proposed("Uninstall", "com.tinyspeck.slackmacgap");
    assert.equal(caches && knownBytes(caches.frees), 5_000);
    assert.equal(uninstall && knownBytes(uninstall.frees), 9_000);
    // The cache inside Application Support/Slack goes with its folder.
    assert.deepEqual(
      uninstall?.effect._tag === "Trash" ? [...uninstall.effect.paths].toSorted() : [],
      [slackApp, lib("Application Support/Slack"), lib("Caches/com.tinyspeck.slackmacgap")],
    );
    const running = caches?.guards.find((guard) => guard._tag === "ProcessNotRunning");
    assert.ok(
      running?._tag === "ProcessNotRunning" && running.bundleIds.includes(slackHelper.bundleId),
    );
  });

  test("a removed app's cache is a leftover, removed only if the app stays absent", async () => {
    const [leftover] = await proposed("RemoveLeftovers");
    assert.equal(leftover?.owner.key, "leftover:com.vendor.gone");
    assert.ok(leftover?.guards.some((guard) => guard._tag === "OwnerAbsent"));
  });

  test("pnpm prunes the store it uses; the version it no longer uses goes to the Trash", async () => {
    const [prune] = await proposed("CleanWithTool", "pnpm");
    const [old] = await proposed("TrashOldStore");
    assert.deepEqual(prune?.effect, {
      _tag: "ToolCommand",
      argv: ["pnpm", "store", "prune"],
      cwd: null,
    });
    assert.deepEqual(prune?.frees, { _tag: "Unknown" });
    assert.deepEqual(old?.targets, [lib("pnpm/store/v3")]);
  });

  test("a tool that does not answer is found where its rule says, as a weaker claim", async () => {
    const { map } = await surveyed;
    const npm = map.claims.get(at(".npm/_cacache"));
    assert.equal(npm?.strength, "Rule");
    assert.equal(npm?.evidence[0]?._tag, "PathRule");
  });

  test("cloud folders get notices, a duplicate warning, and nothing that deletes", async () => {
    const { proposals } = await surveyed;
    const cloud = proposals.filter((one) => one.owner.driver === "cloud");
    assert.ok(cloud.every((one) => one.effect._tag === "ReportOnly"));
    assert.ok(cloud.some((one) => one.why.includes("signed in twice")));
    const trashes = proposals.flatMap((one) =>
      one.effect._tag === "Trash" ? one.effect.paths : [],
    );
    assert.ok(trashes.every((path) => !path.startsWith(lib("CloudStorage"))));
  });

  test("the residual keeps the rest and lists its biggest folder as unknown", async () => {
    assert.equal(
      await ownerTotal("residual", "unclaimed"),
      100_000 - 9_000 + 1_000 - 500 - 10_000 - 14_000 - 800,
    );
    const unknown = await proposed("UnknownFolder");
    assert.deepEqual(
      unknown.map((one) => one.targets[0]),
      [at("Movies")],
    );
  });

  test("another filesystem under the home folder is excluded, not counted", async () => {
    const { map } = await surveyed;
    assert.equal(map.claims.get(lib("Developer/CoreDevice/DeviceFS"))?.boundary, "Exclude");
  });
});

describe("law GD1: every guard the residual plans stops its step", () => {
  const coverage = guardCoverage(residualDriver);

  test("it plans only reports, which run nothing", async () => {
    const { proposals, map } = await surveyed;
    await coverage.check(proposals, { run: onLayer(world), map, home: HOME });
  });
});
