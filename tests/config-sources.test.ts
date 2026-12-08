// The config's new keys: an existing config.json without them still loads
// with their defaults, a bad value is refused, and the diff a waiting run
// shows compares what the keys mean, not how they are written.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";
import { Schema } from "effect";
import { resolveConfig } from "../src/domain/config.ts";
import { protectsAny, selectsAnyForDeletion } from "../src/domain/pathPattern.ts";
import { looksSecret } from "../src/engine/drivers/repos/artifacts.ts";
import { ConfigFile } from "../src/domain/configFile.ts";
import { switchedOn } from "../src/engine/switches.ts";
import { configDiff, formatConfigChange } from "../src/domain/configDiff.ts";
import { canonicalJson } from "../src/store/config.ts";
import { DriverId } from "../src/engine/ids.ts";
import { configFile } from "./support/world.ts";
import { HOME } from "./support/constants.ts";

const decode = Schema.decodeUnknownSync(ConfigFile);

describe("config defaults", () => {
  test("a config without the new keys decodes, and means the defaults", () => {
    const file = decode(JSON.parse(JSON.stringify(configFile)));
    const config = resolveConfig(file, HOME);
    assert.deepEqual(config.ownership, new Map());
    assert.deepEqual(config.sources, {
      docker: false,
      simulators: false,
      caches: false,
      mergedPrs: true,
      devtools: false,
      packages: false,
      runtimes: false,
      models: false,
      drivers: {},
    });
    assert.equal(config.repos.deleteRemoteBranches, true);
  });

  test("an old config's revision text does not change, so no new revision is recorded", () => {
    const file = decode(JSON.parse(JSON.stringify(configFile)));
    assert.equal(canonicalJson(file), canonicalJson(configFile));
    assert.ok(!canonicalJson(file).includes("sources"));
  });

  test("the example config loads", () => {
    const text = readFileSync(join(import.meta.dirname, "../config.example.json"), "utf8");
    const config = resolveConfig(decode(JSON.parse(text)), HOME);
    assert.equal(config.sources.mergedPrs, true);
  });

  test("each key may be given alone; the others keep their defaults", () => {
    const file = decode({ ...configFile, sources: { docker: true } });
    const config = resolveConfig(file, HOME);
    assert.deepEqual(config.sources, {
      docker: true,
      simulators: false,
      caches: false,
      mergedPrs: true,
      devtools: false,
      packages: false,
      runtimes: false,
      models: false,
      drivers: { docker: true },
    });
    assert.equal(config.repos.deleteRemoteBranches, true);
  });

  test("a driver's own switch wins over its category's; without one, the category decides", () => {
    const on = (sources: object, driver: string, kind: string) =>
      switchedOn(resolveConfig(decode({ ...configFile, sources }), HOME).sources, driver, kind);
    // The category keys still decode and map onto the drivers.
    assert.equal(on({ caches: true }, "devToolData", "TrashOldVersion"), true);
    assert.equal(on({ caches: true }, "homebrew", "BrewCleanup"), true);
    // A driver's key, either way.
    assert.equal(on({ caches: true, homebrew: false }, "homebrew", "BrewCleanup"), false);
    assert.equal(on({ caches: false, devToolData: true }, "devToolData", "TrashOldVersion"), true);
    assert.equal(on({ caches: true, homebrew: false }, "devToolData", "TrashOldVersion"), true);
    // The same key for a category and its driver means one thing.
    assert.equal(on({ docker: true }, "docker", "PruneBuildCache"), true);
    // Without a key, a driver off until it is on stays off.
    const config = resolveConfig(decode(configFile), HOME);
    assert.equal(switchedOn(config.sources, "homebrew", "BrewCleanup"), false);
  });

  test("a driver's switch changed since a run was planned is a change of its own", () => {
    const planned = decode(configFile);
    const now = decode({ ...configFile, sources: { packageManagers: true } });
    assert.deepEqual(configDiff(planned, now), [
      { _tag: "SwitchChanged", field: "sources.packageManagers", from: false, to: true },
    ]);
  });

  test("a bad switch is refused", () => {
    assert.throws(() => decode({ ...configFile, sources: { docker: "yes" } }));
  });

  test("ownership names a driver per path, with ~ expanded; a bad driver id is refused", () => {
    const file = decode({ ...configFile, ownership: { "~/Library/Caches/Homebrew": "homebrew" } });
    assert.deepEqual(
      [...resolveConfig(file, HOME).ownership],
      [[`${HOME}/Library/Caches/Homebrew`, "homebrew"]],
    );
    assert.throws(() => decode({ ...configFile, ownership: { "~/x": "Not An Id" } }));
    assert.throws(() => decode({ ...configFile, ownership: { "relative/x": "homebrew" } }));
  });
});

describe("config diff of the new keys", () => {
  test("a key written out with its default is no change", () => {
    const explicit: ConfigFile = {
      ...configFile,
      sources: { docker: false, simulators: false, caches: false, merged_prs: true },
      repos: { ...configFile.repos, delete_remote_branches: true },
    };
    assert.deepEqual(configDiff(configFile, explicit), []);
  });

  test("switches and ownership show what changed", () => {
    const before: ConfigFile = {
      ...configFile,
      ownership: { "~/a": DriverId.make("homebrew"), "~/b": DriverId.make("xcode") },
    };
    const changed: ConfigFile = {
      ...configFile,
      sources: { docker: true },
      repos: { ...configFile.repos, delete_remote_branches: false },
      ownership: { "~/a": DriverId.make("appFootprint"), "~/c": DriverId.make("repos") },
    };
    const diff = configDiff(before, changed);
    assert.deepEqual(diff, [
      { _tag: "SwitchChanged", field: "sources.docker", from: false, to: true },
      { _tag: "SwitchChanged", field: "repos.delete_remote_branches", from: true, to: false },
      { _tag: "OwnershipChanged", path: "~/a", from: "homebrew", to: "appFootprint" },
      { _tag: "OwnershipChanged", path: "~/b", from: "xcode", to: null },
      { _tag: "OwnershipChanged", path: "~/c", from: null, to: "repos" },
    ]);
    assert.deepEqual(
      diff.map((change) => formatConfigChange(change)),
      [
        "sources.docker: false -> true",
        "repos.delete_remote_branches: true -> false",
        "ownership ~/a: homebrew -> appFootprint",
        "ownership ~/b: xcode -> (undecided)",
        "ownership ~/c: (undecided) -> repos",
      ],
    );
  });
});

// The owner's path patterns (decision 2026-12-04): one that keeps covers
// what it names whole, `~/work/**` a repository in a hidden folder under
// ~/work too; one that deletes reads as a shell does and takes a hidden
// folder only where it spells the dot. tests/oracles/pathPattern.oracle.test.ts
// holds the laws; these are the owner's examples.
describe("the owner's path patterns", () => {
  test("a protecting one covers hidden folders as any other", () => {
    assert.ok(protectsAny("/h/work/.archive/repo", ["/h/work/**"]));
    assert.ok(protectsAny("/h/work/repo/.git", ["/h/work/*/*"]));
    assert.ok(protectsAny("/h/.config/x", ["/h/.config/**"]));
    assert.ok(!protectsAny("/h/workshop/.x", ["/h/work/**"]));
    assert.ok(!protectsAny("/h/work/x", ["/h/work/.*"]));
    assert.ok(protectsAny("/h/work/.x", ["/h/work/.*"]));
  });

  test("a deleting one takes a hidden folder only where it spells the dot", () => {
    assert.ok(!selectsAnyForDeletion("/h/work/.archive/repo", ["/h/work/**"]));
    assert.ok(!selectsAnyForDeletion(".hidden", ["*"]));
    assert.ok(selectsAnyForDeletion("/h/.cache/x", ["/h/.cache/**"]));
    assert.ok(selectsAnyForDeletion("/h/work/app/.next", ["/h/**/.next"]));
    assert.ok(!selectsAnyForDeletion("/h/.work/app/.next", ["/h/**/.next"]));
    assert.ok(selectsAnyForDeletion(".hidden-tmp", [".hidden*"]));
  });

  // A secret's name is protecting: a hidden key file looks like secrets too.
  test("a hidden name looks like secrets as a plain one does", () => {
    for (const name of [".server.key", ".prod.pem", ".my_token", "server.key", ".env.local"]) {
      assert.ok(looksSecret(name), name);
    }
    assert.ok(!looksSecret(".cache"));
  });
});
