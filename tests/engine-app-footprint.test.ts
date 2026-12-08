// The app-footprint driver over a made-up Mac: what it claims (by the
// precedence: containers, groups, bundle ids, prefixes, names, vendor
// folders, LaunchAgents; the protection list; what cannot be read), the
// rebuildable folders it finds inside an app's data, and what it proposes for
// installed apps (caches, offline caches, old versions, reset, uninstall) and
// for leftovers (idle, recent, or only a notice).
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { AbsolutePath } from "../src/domain/primitives.ts";
import type { ActionProposal } from "../src/engine/action.ts";
import { ownerOf } from "../src/engine/ownership.ts";
import { reclaimable } from "../src/engine/reclaim.ts";
import { RECENT_LEFTOVER } from "../src/engine/leftovers.ts";
import { preselectOf } from "../src/engine/modes.ts";
import {
  bundle,
  caskApp,
  everyApp,
  claimAt,
  DAY,
  defaultDetails,
  proposalsOf,
  safari,
  setappApp,
  sheets,
  storeApp,
  surveyed,
  used,
  vpn,
  writer,
} from "./support/appFootprint.ts";
import { lib, measured, NOW } from "./support/constants.ts";

const base = surveyed();

const ownerKey = async (path: string) =>
  ownerOf((await base).map, AbsolutePath.make(path))?.owner.key;
const facet = async (path: string) => claimAt(await base, path as never)?.facet;

const trashed = (proposal: ActionProposal | undefined) =>
  proposal?.effect._tag === "Trash" ? [...proposal.effect.paths].toSorted() : [];

const factsOf = (proposal: ActionProposal | undefined) =>
  proposal?.facts as Record<string, unknown> | undefined;

describe("what the driver claims", () => {
  test("an app's bundle, its folders by bundle id, prefix and container metadata", async () => {
    assert.equal(await ownerKey("/Applications/Writer.app"), "com.acme.writer");
    assert.equal(await ownerKey(lib("Caches/com.acme.writer")), "com.acme.writer");
    assert.equal(await ownerKey(lib("Caches/com.acme.writer.ShipIt")), "com.acme.writer");
    assert.equal(await ownerKey(lib("Containers/com.acme.writer")), "com.acme.writer");
    assert.equal(await ownerKey(lib("Preferences/com.acme.writer.plist")), "com.acme.writer");
  });

  test("a group listed by two apps is shared; by one app it is that app's", async () => {
    assert.equal(
      await ownerKey(lib("Group Containers/ABCDE12345.com.acme.suite")),
      "group:ABCDE12345.com.acme.suite",
    );
    assert.equal(await ownerKey(lib("Group Containers/group.com.acme.writer")), "com.acme.writer");
  });

  test("Apple's system apps are not claimed, not even their bundle", async () => {
    assert.equal(await ownerKey(lib("Caches/com.apple.Safari")), "unclaimed");
    assert.equal(await ownerKey(safari.path), undefined);
  });

  test("a vendor folder's product is its app's; its other children stay unknown", async () => {
    assert.equal(await ownerKey(lib("Application Support/Google/Chrome")), "com.google.Chrome");
    assert.equal(await ownerKey(lib("Caches/Google/Chrome")), "com.google.Chrome");
    assert.equal(await ownerKey(lib("Application Support/Google/GoogleUpdater")), "unclaimed");
  });

  test("a LaunchAgent running a program inside an app is that app's; a missing program's is a leftover", async () => {
    assert.equal(
      await ownerKey(lib("LaunchAgents/com.acme.writer.agent.plist")),
      "com.acme.writer",
    );
    assert.equal(await facet(lib("LaunchAgents/com.acme.writer.agent.plist")), "LaunchAgent");
    assert.equal(
      await ownerKey(lib("LaunchAgents/com.gone.agent.plist")),
      "leftover:com.gone.agent",
    );
  });

  test("a container we may not read is unreadable, never a leftover", async () => {
    assert.equal(await ownerKey(lib("Containers/com.locked.app")), "unreadable");
    const [said] = proposalsOf(await base, "unreadable");
    assert.equal(said?.effect._tag, "ReportOnly");
  });

  test("secrets and protected apps are never leftovers; plain names stay unknown", async () => {
    assert.equal(await ownerKey(lib("Caches/com.1password.old")), "unclaimed");
    assert.equal(await ownerKey(lib("Application Support/com.figma.Gone")), "unclaimed");
    assert.equal(await ownerKey(lib("Application Support/Some Game")), "unclaimed");
  });

  test("leftovers keep the team their container names, for OwnerAbsent", async () => {
    const claim = claimAt(await base, lib("Containers/4F0C-UUID"));
    assert.equal(claim?.owner.key, "leftover:com.gone.catalyst");
    assert.ok(claim?.evidence.some((one) => one._tag === "TeamId" && one.teamId === "GONE123456"));
  });
});

const writerSupport = (relative: string) => lib(`Application Support/Writer/${relative}`);

describe("rebuildable folders inside an app's data", () => {
  test("Chromium's caches by name, in partitions and in the current profile version", async () => {
    for (const path of [
      "Code Cache",
      "Cache",
      "Partitions/main/GPUCache",
      "DesktopProfile/v2/DawnCache",
    ]) {
      assert.equal(await facet(writerSupport(path)), "Cache", path);
    }
    assert.equal(await facet(writerSupport("Local Storage")), undefined);
    assert.equal(await facet(writerSupport("Partitions/main/IndexedDB")), undefined);
  });

  test("Service Worker caches are offline caches; older profile versions are old versions", async () => {
    assert.equal(await facet(writerSupport("Service Worker/CacheStorage")), "OfflineCache");
    assert.equal(await facet(writerSupport("Service Worker/Database")), undefined);
    assert.equal(await facet(writerSupport("DesktopProfile/v1")), "OldVersion");
  });

  test("a folder named Cache with no Chromium marker beside it is not a cache", async () => {
    assert.equal(await facet(lib("Application Support/Some Game/Cache")), undefined);
  });

  test("a container's Caches are its app's cache", async () => {
    assert.equal(await facet(lib("Containers/com.acme.writer/Data/Library/Caches")), "Cache");
  });

  test("a rule names a browser profile's caches the allow-list does not see", async () => {
    const claim = claimAt(await base, lib("Application Support/Google/Chrome/Default/Code Cache"));
    assert.equal(claim?.owner.key, "com.google.Chrome");
    assert.equal(claim?.facet, "Cache");
  });
});

describe("what it proposes for an installed app", () => {
  test("ClearCaches takes its caches and logs, ticked, with the app and its helpers not running", async () => {
    const [caches] = proposalsOf(await base, "com.acme.writer", "ClearCaches");
    assert.equal(caches?.preselect, true);
    assert.equal(caches?.risk, "Low");
    assert.ok(trashed(caches).includes(lib("Caches/com.acme.writer")));
    assert.ok(trashed(caches).includes(lib("Application Support/Writer/Code Cache")));
    assert.ok(
      !trashed(caches).includes(lib("Application Support/Writer/Service Worker/CacheStorage")),
    );
    const running = caches?.guards.find((guard) => guard._tag === "ProcessNotRunning");
    assert.ok(
      running?._tag === "ProcessNotRunning" &&
        running.bundleIds.includes("com.acme.writer.helper" as never),
    );
    assert.ok(caches?.guards.some((guard) => guard._tag === "NoOpenHandles"));
  });

  test("offline caches, old versions and a reset are offered apart, never ticked", async () => {
    const found = await base;
    const [offline] = proposalsOf(found, "com.acme.writer", "ClearOfflineCaches");
    const [old] = proposalsOf(found, "com.acme.writer", "RemoveOldVersions");
    const [reset] = proposalsOf(found, "com.acme.writer", "ResetApp");
    assert.deepEqual(trashed(offline), [
      lib("Application Support/Writer/Service Worker/CacheStorage"),
    ]);
    assert.deepEqual(trashed(old), [lib("Application Support/Writer/DesktopProfile/v1")]);
    assert.equal(reset?.risk, "High");
    for (const one of [offline, old, reset]) assert.equal(one?.preselect, false);
    assert.ok(!trashed(reset).includes(writer.path), "a reset keeps the app");
    assert.ok(!trashed(reset).includes(lib("LaunchAgents/com.acme.writer.agent.plist")));
  });

  test("Uninstall takes the app and all it alone keeps, never a shared group", async () => {
    const [uninstall] = proposalsOf(await base, "com.acme.writer", "Uninstall");
    const paths = trashed(uninstall);
    assert.ok(paths.includes(writer.path));
    assert.ok(paths.includes(lib("Group Containers/group.com.acme.writer")));
    assert.ok(!paths.includes(lib("Group Containers/ABCDE12345.com.acme.suite")));
    assert.deepEqual(factsOf(uninstall)?.launchAgents, ["com.acme.writer.agent"]);
    assert.equal(factsOf(uninstall)?.via, "Trash");
    assert.equal(uninstall?.preselect, false);
  });

  test("an app used recently is only offered for uninstall; one kept never is; caches still are", async () => {
    const found = await base;
    assert.deepEqual(
      proposalsOf(found, sheets.bundleId, "Uninstall").map((one) => [one.due, one.preselect]),
      [[false, false]],
    );
    const kept = await surveyed({
      policy: { keep: [writer.bundleId], held: [sheets.bundleId], unusedFor: 180 * DAY },
    });
    assert.deepEqual(proposalsOf(kept, writer.bundleId, "Uninstall"), []);
    assert.equal(proposalsOf(kept, writer.bundleId, "ClearCaches").length, 1);
    // Its deletion is withheld, with why (owner decision 2026-12-05).
    const why = (id: string) =>
      proposalsOf(kept, id, "UninstallWithheld").map((one) =>
        one.effect._tag === "ReportOnly" ? one.effect.hint : null,
      );
    assert.deepEqual(why(writer.bundleId), ["kept by apps.keep in config.json"]);
    assert.deepEqual(why(sheets.bundleId), ["kept (hold)"]);
  });

  test("an app opened before apps.unused_days ago is unused", async () => {
    const details = new Map([...defaultDetails, [writer.bundleId, used(NOW - 200 * DAY)]]);
    const found = await surveyed({ details });
    const [uninstall] = proposalsOf(found, writer.bundleId, "Uninstall");
    assert.ok(uninstall?.why.includes("unused for 200 days"));
  });

  test("App Store apps leave through Finder, casks through brew --zap, Setapp apps in Setapp", async () => {
    const found = await base;
    const [store] = proposalsOf(found, storeApp.bundleId, "Uninstall");
    assert.equal(factsOf(store)?.via, "Finder");
    assert.ok(store?.guards.some((guard) => guard._tag === "AdminRequired"));
    const [cask] = proposalsOf(found, caskApp.bundleId, "Uninstall");
    assert.equal(factsOf(cask)?.via, "Homebrew");
    assert.ok(
      cask?.guards.some((guard) => guard._tag === "ToolAvailable" && guard.tool === "brew"),
    );
    const setapp = proposalsOf(found, setappApp.bundleId);
    assert.deepEqual(
      setapp.map((one) => one.kind).filter((kind) => kind !== "ClearCaches" && kind !== "ResetApp"),
      ["UninstallWithheld"],
    );
    assert.ok(setapp.find((one) => one.kind === "UninstallWithheld")?.why.includes("Setapp"));
  });

  test("a vendor whose own uninstaller must be used has its deletion withheld, with why", async () => {
    const said = proposalsOf(await base, vpn.bundleId);
    assert.deepEqual(
      said.filter((one) => one.kind === "Uninstall"),
      [],
    );
    assert.ok(said.some((one) => one.kind === "UninstallWithheld" && one.why.includes("Cisco")));
  });

  test("caches and uninstall are both shown; together they free the larger once", async () => {
    const sizes = new Map([
      [writer.path, measured(1_000)],
      [lib("Caches/com.acme.writer"), measured(300)],
      [lib("Application Support/Writer"), measured(700)],
      [lib("Application Support/Writer/Code Cache"), measured(200)],
    ]);
    const found = await surveyed({ sizes });
    const mine = proposalsOf(found, writer.bundleId).filter(
      (one) => one.kind === "ClearCaches" || one.kind === "Uninstall",
    );
    assert.equal(mine.length, 2);
    assert.equal(reclaimable(mine), 2_000);
  });
});

describe("what it proposes for leftovers", () => {
  const key = "leftover:com.gone.app";
  const find = `find ${lib("Caches/com.gone.app")} -mmin -43200 -mmin +0 -print -quit`;

  test("idle for 30 days, from a complete inventory: offered, but Lost, so never ticked", async () => {
    const found = await surveyed({ answers: { [find]: "" } });
    const [removal] = proposalsOf(found, key, "RemoveLeftovers");
    assert.equal(removal?.risk, "Medium");
    assert.equal(removal?.regenerates, "Lost");
    assert.equal(removal?.preselect, false);
    assert.equal(removal?.consent, "Required");
    const idle = removal?.guards.find((guard) => guard._tag === "NotModifiedSince");
    assert.equal(idle?._tag === "NotModifiedSince" && idle.since, NOW - 30 * DAY);
    assert.ok(removal?.guards.some((guard) => guard._tag === "OwnerAbsent"));
  });

  test("changed recently: offered, riskier, never ticked", async () => {
    const answers = { [find]: `${lib("Caches/com.gone.app")}/x\n` };
    const [removal] = proposalsOf(await surveyed({ answers }), key, "RemoveLeftovers");
    assert.equal(removal?.risk, "High");
    assert.equal(removal?.preselect, false);
    assert.equal(preselectOf(removal ?? assert.fail("no removal")), false);
    assert.ok(removal?.why.startsWith(RECENT_LEFTOVER));
  });

  test("of unknown age: only reported (unknown ⇒ keep)", async () => {
    const [removal] = proposalsOf(await surveyed({ answers: {} }), key, "RemoveLeftovers");
    assert.equal(removal?.effect._tag, "ReportOnly");
    assert.deepEqual(removal?.frees, { _tag: "Unknown" });
  });

  test("from an incomplete inventory, only a notice", async () => {
    const found = await surveyed({ complete: false });
    assert.deepEqual(
      proposalsOf(found, key).map((one) => one.kind),
      ["Notice"],
    );
  });

  test("Spotlight finding the app elsewhere makes it a notice", async () => {
    const answers = {
      "mdfind kMDItemCFBundleIdentifier == 'com.gone.app'": "/Volumes/Ext/Gone.app\n",
    };
    const found = await surveyed({ answers });
    const [said] = proposalsOf(found, key);
    assert.equal(said?.kind, "Notice");
    assert.ok(said?.why.includes("/Volumes/Ext/Gone.app"));
  });

  test("a leftover whose size could not be read is a notice", async () => {
    const sizes = new Map([
      [lib("Caches/com.gone.app"), { _tag: "Unreadable", reason: "TCC" } as const],
    ]);
    const [said] = proposalsOf(await surveyed({ sizes }), key);
    assert.equal(said?.kind, "Notice");
  });

  test("a container leftover must find its team absent too", async () => {
    const [removal] = proposalsOf(await base, "leftover:com.gone.catalyst", "RemoveLeftovers");
    const absent = removal?.guards.find((guard) => guard._tag === "OwnerAbsent");
    assert.ok(absent?._tag === "OwnerAbsent" && absent.teamIds.includes("GONE123456" as never));
  });

  test("nothing reaching a protected path is offered", async () => {
    const keyring = bundle("com.acme.keychain-sync", "Keyring", { teamId: null });
    const guarded = await surveyed({
      bundles: [...everyApp, keyring],
      extraFolders: { [lib("Caches")]: ["com.acme.keychain-sync"] },
    });
    assert.deepEqual(proposalsOf(guarded, keyring.bundleId), []);
    assert.deepEqual(guarded.refused, []);
  });
});
