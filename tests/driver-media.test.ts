// What a driver scans, in the owner's words (decision 2026-12-08): a root or a place it does not scan
// says why and what to add to config.json; one on a medium it does not support says what it works
// on; one no driver can scan says so.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { resolveConfig } from "../src/domain/config.ts";
import { mountLineCandidates } from "../src/domain/mountLines.ts";
import type { MountTable } from "../src/domain/medium.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { nodePort } from "../src/system/mountTable.ts";
import { localTable, placesOver } from "../src/system/Places.ts";
import { configFile } from "./support/world.ts";
import { Effect } from "effect";
import { scanRows, withMedium, withMount } from "../src/domain/driverMedia.ts";

const HOME = AbsolutePath.make("/Users/h");

const LINES = [
  "/dev/disk3s5 on / (apfs, local, journaled)",
  "/dev/disk4s1 on /Volumes/USB (exfat, local, nodev, nosuid, noowners)",
  "orbstack:/ on /Users/h/OrbStack (nfs, nodev, nosuid, mounted by h)",
  "devices -- file:///x on /Users/h/Library/Developer/CoreDevice/DeviceFS (devicefs, local, nodev, nosuid, fskit, mounted by h)",
];

const table: MountTable = {
  ...localTable(HOME),
  mounts: LINES.flatMap((line) => mountLineCandidates(line).slice(0, 1)),
};

const placesFor = (repos: object) =>
  placesOver(nodePort(HOME), table, {
    home: HOME,
    scans: resolveConfig({ ...configFile, repos: { ...configFile.repos, ...repos } }, HOME).scans,
  });

describe("a root of the repositories", () => {
  test("on an external disk it does not scan: what to add", () => {
    assert.equal(
      placesFor({}).refuseRoot("/Volumes/USB/work", "repos", "repos.roots"),
      '/Volumes/USB/work (repos.roots) is on an external disk (exfat): Repositories is not set to scan it: add "Removable" to repos.media or "/Volumes/USB" to repos.mounts',
    );
  });

  test("on an external disk it chose, or on a mount it named, is scanned", () => {
    assert.equal(
      placesFor({ media: ["Local", "Removable"] }).refuseRoot(
        "/Volumes/USB/work",
        "repos",
        "repos.roots",
      ),
      null,
    );
    assert.equal(
      placesFor({ mounts: ["~/OrbStack"] }).refuseRoot(
        "/Users/h/OrbStack/ubuntu/home",
        "repos",
        "repos.roots",
      ),
      null,
    );
  });

  test("on a medium it does not support: what it works on", () => {
    assert.equal(
      placesFor({ mounts: ["~/Library/Developer/CoreDevice/DeviceFS"] }).refuseRoot(
        "/Users/h/Library/Developer/CoreDevice/DeviceFS/x",
        "repos",
        "repos.roots",
      ),
      "~/Library/Developer/CoreDevice/DeviceFS/x (repos.roots) is on a virtual file system (devicefs): Repositories works only on this Mac's disk, an external disk, a network mount and a VM share, so it is not scanned",
    );
  });
});

describe("a place no driver scans", () => {
  test("is listed once, with what to add, or that no driver works there", async () => {
    const places = placesFor({});
    for (const path of [
      "/Users/h/OrbStack/x",
      "/Users/h/Library/Developer/CoreDevice/DeviceFS/y",
    ]) {
      assert.equal(places.enters(path), false);
    }
    assert.equal(places.enters("/Users/h/OrbStack/z"), false);
    assert.deepEqual(await Effect.runPromise(places.skipped), [
      {
        path: "/Users/h/Library/Developer/CoreDevice/DeviceFS",
        reason: "is a virtual file system (devicefs): no driver works there",
      },
      {
        path: "/Users/h/OrbStack",
        reason:
          'is a VM share (OrbStack, nfs): no driver is set to scan it: add "VmShare" to repos.media or "~/OrbStack" to repos.mounts',
      },
    ]);
  });

  test("a mount one driver names is entered by its walks only", () => {
    const places = placesFor({ mounts: ["~/OrbStack"] });
    assert.equal(places.enters("/Users/h/OrbStack/x"), true);
    assert.equal(places.as("repos").enters("/Users/h/OrbStack/x"), true);
    assert.equal(places.as("residual").enters("/Users/h/OrbStack/x"), false);
  });
});

const rowOf = (file: typeof configFile, driver: string) =>
  scanRows(file).find((one) => one.driver === driver) ?? assert.fail(driver);

describe("the settings' rows of what each driver scans", () => {
  test("each driver whose section chooses, with what it supports and scans by default", () => {
    const repos = rowOf(configFile, "repos");
    assert.deepEqual(
      [repos.key, repos.supports, repos.defaults, repos.media, repos.mounts],
      ["repos", ["Local", "Removable", "Network", "VmShare"], ["Local"], null, []],
    );
    assert.deepEqual(rowOf(configFile, "cloud").defaults, ["FileProvider"]);
    assert.ok(!scanRows(configFile).some((one) => one.driver === "archives"));
  });

  test("adding a medium starts from the defaults; a mount is named once, and taken out", () => {
    const added = withMedium(configFile, rowOf(configFile, "repos"), "Removable", true);
    assert.deepEqual(added.repos.media, ["Local", "Removable"]);
    const mounted = withMount(added, rowOf(added, "repos"), "/Volumes/Work", true);
    const twice = withMount(mounted, rowOf(mounted, "repos"), "/Volumes/Work", true);
    assert.deepEqual(twice.repos.mounts, ["/Volumes/Work"]);
    const gone = withMount(twice, rowOf(twice, "repos"), "/Volumes/Work", false);
    assert.deepEqual(gone.repos.mounts, []);
    const none = withMedium(gone, rowOf(gone, "repos"), "Local", false);
    assert.deepEqual(none.repos.media, ["Removable"]);
  });
});
