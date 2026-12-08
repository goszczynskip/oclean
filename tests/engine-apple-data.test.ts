// The macOS data driver: Messages, Mail, Photos, backups, Spotlight, the
// Trash and swap are pointed at, never touched; the user's logs go only when a
// week old and never an app's own Logs/<name>; saved window states only after
// a month; system-wide logs need an administrator and are only reported; local
// snapshots are counted, with the administrator deleting them needs.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { appleDataDriver } from "../src/engine/drivers/appleData/driver.ts";
import { snapshotCount, userBucket } from "../src/engine/drivers/appleData/places.ts";
import type { Claim } from "../src/engine/claim.ts";
import type { Driver } from "../src/engine/driver.ts";
import { Effect } from "effect";
import { DriverId, OwnerKey } from "../src/engine/ids.ts";
import { at } from "./support/constants.ts";
import { checkGuards, findIdle, proposalsOf, surveyOf, trashed } from "./support/engineWorld.ts";
import { guardCoverage } from "./support/guardStops.ts";

const logs = at("Library/Logs");
const savedState = at("Library/Saved Application State");

// An app that claims its own logs folder, as appFootprint does.
const slackLogs: Claim = {
  path: at("Library/Logs/Slack"),
  owner: {
    driver: DriverId.make("appFootprint"),
    key: OwnerKey.make("com.tinyspeck.slackmacgap"),
    label: "Slack",
  },
  strength: "Exact",
  evidence: [{ _tag: "Name", name: "Slack", source: "test" }],
  facet: "Logs",
  boundary: null,
};
const slack: Driver = {
  ...appleDataDriver,
  id: DriverId.make("appFootprint"),
  discover: () => Effect.succeed([slackLogs]),
  propose: () => Effect.succeed([]),
};

const APPLE_WORLD = {
  drivers: [appleDataDriver, slack],
  host: {
    answers: {
      [findIdle(logs, 7 * 1440)]: `${logs}/old.log\n${logs}/Slack\n${logs}/DiagnosticReports\n`,
      [findIdle(savedState, 30 * 1440)]: `${savedState}/com.old.app.savedState\n`,
      "tmutil listlocalsnapshots /":
        "Snapshots for disk /:\ncom.apple.TimeMachine.2026-12-01-101010.local\n",
      "getconf DARWIN_USER_TEMP_DIR": "/var/folders/ab/xyz123/T/\n",
    },
    folders: {
      [logs]: ["old.log", "new.log", "Slack", "DiagnosticReports"],
      [`${logs}/DiagnosticReports`]: ["a.ips"],
      [savedState]: ["com.old.app.savedState", "com.new.app.savedState"],
      [at("Library/Messages")]: ["chat.db"],
      [at("Pictures")]: ["Photos Library.photoslibrary"],
      [at(".Trash")]: ["x"],
      "/private/var/vm": ["swapfile0"],
      "/private/var/log": ["system.log"],
      "/private/var/folders/ab/xyz123": ["T", "C"],
    },
  },
};

const surveyed = surveyOf(APPLE_WORLD);

// What the driver proposed, refused or not. LATER(engine): the engine's
// refusal also applies path protection to report-only proposals, so notices on
// /private/var/vm and /private/var/log are refused although they run nothing.
const proposedAll = async () => {
  const done = await surveyed;
  return [...done.proposals, ...done.refused.map((one) => one.proposal)];
};

describe("logs", () => {
  test("only week-old entries go, never an app's own folder or one claimed on its own", async () => {
    const userLogs = proposalsOf(await surveyed, "TrashContents", "userLogs").find(
      (one) => one.targets[0] === logs,
    );
    assert.deepEqual(trashed(userLogs), [`${logs}/old.log`]);
    assert.deepEqual(userLogs?.frees, { _tag: "Unknown" });
    const idle = userLogs?.guards.find((guard) => guard._tag === "NotModifiedSince");
    assert.deepEqual(idle?._tag === "NotModifiedSince" ? idle.paths : [], [`${logs}/old.log`]);
  });

  test("system logs are reported, with the administrator they need", async () => {
    const system = (await proposedAll()).find(
      (one) => one.kind === "Report" && one.owner.key === "systemLogs",
    );
    assert.equal(system?.effect._tag, "ReportOnly");
    assert.ok(system?.guards.some((guard) => guard._tag === "AdminRequired"));
  });
});

describe("items", () => {
  test("a saved window state goes after a month, a recent one stays", async () => {
    const [states] = proposalsOf(await surveyed, "TrashItems", "savedState");
    assert.deepEqual(trashed(states), [`${savedState}/com.old.app.savedState`]);
    assert.equal(states?.risk, "Medium");
  });
});

describe("report and point", () => {
  test("Messages, Photos and the Trash are notices that open the right place", async () => {
    const notices = proposalsOf(await surveyed, "Notice");
    const open = (key: string) => {
      const one = notices.find((notice) => notice.owner.key === key);
      return one?.effect._tag === "ReportOnly" ? one.effect.open : null;
    };
    assert.equal(open("messages"), "/System/Applications/Messages.app");
    assert.equal(open("photos"), "/System/Applications/Photos.app");
    assert.equal(notices.find((one) => one.owner.key === "trash")?.risk, "High");
    assert.ok(
      (await surveyed).proposals
        .filter((one) => ["messages", "photos", "trash", "virtualMemory"].includes(one.owner.key))
        .every((one) => one.effect._tag === "ReportOnly"),
    );
  });

  test("local snapshots are counted beside swap, needing an administrator to delete", async () => {
    const notices = (await proposedAll()).filter((one) => one.owner.key === "virtualMemory");
    const snapshots = notices.find((one) => one.why.includes("snapshot"));
    assert.ok(snapshots?.why.startsWith("1 local Time Machine snapshot"));
    assert.ok(snapshots?.guards.some((guard) => guard._tag === "AdminRequired"));
    assert.equal(snapshotCount("Snapshots for disk /:\n"), 0);
  });

  test("the user's own temporary folder is found from getconf, through /private", async () => {
    assert.equal(userBucket("/var/folders/ab/xyz123/T/\n"), "/private/var/folders/ab/xyz123");
    const { map } = await surveyed;
    assert.equal(
      map.claims.get(userBucket("/var/folders/ab/xyz123/T/") ?? at("x"))?.owner.key,
      "userTemp",
    );
  });
});

describe("law GD1: every guard the driver plans stops its step", () => {
  const coverage = guardCoverage(appleDataDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    await checkGuards(coverage, APPLE_WORLD);
  });
});
