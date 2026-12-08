// Every driver of the macOS registry at once, on one made-up Mac: no path is
// owned twice, CoreDevice's DeviceFS (another filesystem) is never sized, a
// cloud folder refuses whoever else would delete in it, a tool's cache named
// like a bundle id (SwiftPM's) is the tool's and not an app's leftover, and
// the owners together hold no more than the folders looked at.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { resolveConfig } from "../src/domain/config.ts";
import { AbsolutePath, Bytes } from "../src/domain/primitives.ts";
import { actionId, type ActionProposal } from "../src/engine/action.ts";
import { refusal } from "../src/engine/refusal.ts";
import { AppInventory } from "../src/engine/drivers/appFootprint/inventory.ts";
import { ReposEnv, type ReposEnvApi } from "../src/engine/drivers/repos/env.ts";
import { survey } from "../src/engine/engine.ts";
import { Host } from "../src/engine/host.ts";
import { ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { Drivers } from "../src/engine/registry.ts";
import { pathRules } from "../src/engine/rules/pathRules.ts";
import { type Sized, Walker } from "../src/engine/walker.ts";
import { bundle } from "./support/appFootprint.ts";
import { configFile } from "./support/world.ts";
import { noEvictor } from "./support/engine.ts";
import { at, HOME, lib, NOW } from "./support/constants.ts";
import { localPlaces } from "../src/system/Places.ts";

const DEVICE_FS = lib("Developer/CoreDevice/DeviceFS");
const DRIVE = lib("Mobile Documents/com~apple~CloudDocs");
const SWIFTPM = lib("Caches/org.swift.swiftpm");

const slack = bundle("com.tinyspeck.slackmacgap", "Slack");
const docker = bundle("com.docker.docker", "Docker");
const DOCKER_DATA = lib("Containers/com.docker.docker");
const DOCKER_GROUP = lib("Group Containers/group.com.docker");

// The repositories' services with no repository anywhere.
const noRepositories: ReposEnvApi = {
  home: HOME,
  config: Effect.succeed(resolveConfig(configFile, HOME).repos),
  sources: Effect.succeed(resolveConfig(configFile, HOME).sources),
  holds: () => Effect.succeed([]),
  archives: Effect.succeed(new Map()),
  lastGc: Effect.succeed(new Map()),
  addArchive: () => Effect.void,
  deleteArchive: () => Effect.void,
  findRepos: Effect.succeed([]),
  exists: () => Effect.succeed(false),
  git: {} as ReposEnvApi["git"],
  branches: {} as ReposEnvApi["branches"],
  pulls: {} as ReposEnvApi["pulls"],
  archiver: {} as ReposEnvApi["archiver"],
  removeTree: () => Effect.void,
  trash: () => Effect.succeed([]),
};

const sizes: Readonly<Record<string, number>> = {
  [HOME]: 200_000,
  "/Applications": 20_000,
  [SWIFTPM]: 3_000,
  [lib("Caches/com.tinyspeck.slackmacgap")]: 2_000,
  [lib("Application Support/Slack")]: 4_000,
  [lib("Developer")]: 9_000,
  [lib("Developer/Xcode/DerivedData")]: 9_000,
  [lib("Mobile Documents")]: 6_000,
  [DRIVE]: 5_000,
  [`${DRIVE}/Photos`]: 5_000,
  [at(".npm/_cacache")]: 1_000,
  [slack.path]: 10_000,
  [docker.path]: 2_000,
  [DOCKER_DATA]: 42_800,
  [DOCKER_GROUP]: 300,
};

// Every path the walker was asked to size.
const asked: Array<string> = [];

const walker = Layer.succeed(Walker, {
  size: (paths) =>
    Effect.sync(() => {
      asked.push(...paths);
      return new Map(
        paths.map((path): [AbsolutePath, Sized] => {
          const bytes = sizes[path];
          return [
            path,
            bytes === undefined
              ? { _tag: "Missing" }
              : { _tag: "Measured", bytes: Bytes.make(bytes), complete: true },
          ];
        }),
      );
    }),
  largest: () => Effect.succeed([]),
});

const machine = Layer.mergeAll(
  Drivers.forPlatform("darwin"),
  walker,
  AppInventory.fixed(
    { bundles: [slack, docker], complete: true },
    new Map([
      [
        DOCKER_DATA,
        { identifier: "com.docker.docker", applicationBundle: docker.path, teamId: null },
      ],
    ]),
  ),
  Layer.succeed(ReposEnv, noRepositories),
  noEvictor,
  Host.fixed({
    home: HOME,
    answers: {
      "/sbin/mount": `/dev/disk3s5 on /System/Volumes/Data (apfs, local)\ndevices on ${DEVICE_FS} (devicefs, local, nodev, nosuid)\n`,
      "npm config get cache": `${at(".npm")}\n`,
      // Docker is installed; Docker Desktop's context does not answer.
      "docker context ls --format json": "",
    },
    devices: { [DEVICE_FS]: 9, [lib("Developer/CoreDevice")]: 1 },
    folders: {
      [HOME]: ["Library", ".npm", "Documents"],
      [lib("Caches")]: ["org.swift.swiftpm", "com.tinyspeck.slackmacgap"],
      [lib("Application Support")]: ["Slack"],
      [lib("Containers")]: ["com.docker.docker"],
      [lib("Group Containers")]: ["group.com.docker"],
      [DOCKER_DATA]: ["Data"],
      [lib("Developer")]: ["CoreDevice", "Xcode"],
      [lib("Developer/CoreDevice")]: ["DeviceFS"],
      [DEVICE_FS]: ["00008110-ABC"],
      [lib("Developer/Xcode")]: ["DerivedData"],
      [lib("Developer/Xcode/DerivedData")]: ["App-abc"],
      [lib("Mobile Documents")]: ["com~apple~CloudDocs"],
      [DRIVE]: ["Photos"],
      [at(".npm")]: ["_cacache"],
      [SWIFTPM]: ["repositories"],
    },
  }),
);

const surveyed = Effect.runPromise(
  survey({
    now: NOW,
    home: HOME,
    running: [],
    rules: pathRules,
    config: resolveConfig(configFile, HOME),
  }).pipe(Effect.provide(machine)),
);

const isAtOrUnder = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

const claimedBy = (view: {
  readonly claims: ReadonlyArray<{ readonly claim: { readonly path: string } }>;
}) => view.claims.map(({ claim }) => claim.path);

const trashesIn = (proposal: ActionProposal, root: string) =>
  proposal.effect._tag === "Trash" && proposal.effect.paths.some((path) => isAtOrUnder(path, root));

describe("the full macOS registry", () => {
  test("no path is owned twice, and nothing is contested here", async () => {
    const found = await surveyed;
    const paths = found.owned.flatMap((view) => claimedBy(view));
    assert.ok(found.owned.length >= 6, "every kind of owner is there");
    assert.equal(new Set(paths).size, paths.length);
    assert.deepEqual(found.map.conflicts, []);
  });

  test("DeviceFS is an Exclude boundary: never sized, nothing claimed inside", async () => {
    const found = await surveyed;
    assert.ok(!asked.some((path) => isAtOrUnder(path, DEVICE_FS)), "never sized");
    const inside = [...found.map.claims.values()].filter(
      (claim) => isAtOrUnder(claim.path, DEVICE_FS) && claim.boundary !== "Exclude",
    );
    assert.deepEqual(inside, []);
    assert.equal(found.map.claims.get(DEVICE_FS)?.boundary, "Exclude");
  });

  test("a cloud folder is Sealed: another owner's Trash inside it is refused", async () => {
    const found = await surveyed;
    assert.equal(found.map.claims.get(DRIVE)?.boundary, "Sealed");
    const target = AbsolutePath.make(`${DRIVE}/Photos`);
    const owner = {
      driver: DriverId.make("packageManagers"),
      key: OwnerKey.make("npm"),
      label: "npm",
    };
    const kind = ActionKind.make("TrashContents");
    const reaching: ActionProposal = {
      id: actionId(owner, kind, target),
      owner,
      kind,
      targets: [target],
      effect: { _tag: "Trash", paths: [target] },
      risk: "Low",
      regenerates: "Rebuilt",
      frees: { _tag: "Unknown" },
      facts: {},
      guards: [],
      consent: "Required",
      why: "",
    };
    assert.notEqual(
      refusal(reaching, found.map, { home: HOME, running: [] }, localPlaces(HOME).mediumOf),
      null,
    );
    // And no proposal of the survey deletes in it but the cloud driver's.
    const others = found.proposals.filter(
      (one) => one.owner.driver !== "cloud" && trashesIn(one, lib("Mobile Documents")),
    );
    assert.deepEqual(others, []);
  });

  test("SwiftPM's cache is the package managers', not an app's leftover", async () => {
    const found = await surveyed;
    assert.equal(found.map.claims.get(SWIFTPM)?.owner.driver, "packageManagers");
    assert.ok(
      !found.proposals.some(
        (one) => one.owner.driver === "appFootprint" && one.targets.includes(SWIFTPM),
      ),
    );
  });

  test("the owners together hold each byte once, no more than the folders looked at", async () => {
    const found = await surveyed;
    const owned = found.owned.reduce((total, view) => total + view.total.bytes, 0);
    const looked = (sizes[HOME] ?? 0) + (sizes["/Applications"] ?? 0);
    assert.ok(owned <= looked, `${owned} ≤ ${looked}`);
  });

  test("Docker Desktop's data is docker's, its app appFootprint's: no tie to decide", async () => {
    const found = await surveyed;
    assert.ok(
      !found.map.conflicts.some(
        (one) =>
          isAtOrUnder(one.path, lib("Containers")) ||
          isAtOrUnder(one.path, lib("Group Containers")),
      ),
    );
    assert.equal(found.map.claims.get(DOCKER_DATA)?.owner.driver, "docker");
    assert.equal(found.map.claims.get(DOCKER_GROUP)?.owner.driver, "docker");
    assert.equal(found.map.claims.get(docker.path)?.owner.driver, "appFootprint");
    const engine = found.owned.find((view) => view.owner.driver === "docker");
    assert.equal(engine?.total.bytes, 42_800 + 300);
    const uninstall = found.proposals.find(
      (one) => one.kind === "Uninstall" && String(one.owner.key) === docker.bundleId,
    );
    assert.deepEqual(uninstall?.targets, [docker.path]);
    assert.match(uninstall?.details ?? "", /managed by Docker — clean it there/);
  });
});
