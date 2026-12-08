// The cloud driver: local and cloud-only bytes told apart without downloading
// (the walker's local size, du -A's logical size); in each iCloud Drive item
// only the local copies untouched for cloud.idle_days, uploaded and not kept
// on this device are evicted, one consent per item, never ticked, and only
// when still synced at verify; a File Provider domain's idle copies are
// evicted the same way per top-level folder, or reported when nothing here
// can evict (no compiler); executing reports what was freed and what kept;
// Sealed folders refuse every other driver's claims and any Trash into them;
// Desktop & Documents sealed when iCloud keeps them; legacy Dropbox folders
// found from Dropbox's own info.json.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { resolveConfig } from "../src/domain/config.ts";
import { AbsolutePath, Bytes, EpochSeconds } from "../src/domain/primitives.ts";
import { isDue, safetyOf } from "../src/engine/action.ts";
import { refusal } from "../src/engine/refusal.ts";
import { cloudDriver } from "../src/engine/drivers/cloud/driver.ts";
import { apparentBytes, footprint } from "../src/engine/drivers/cloud/dataless.ts";
import { dropboxFolders } from "../src/engine/drivers/cloud/roots.ts";
import { packageManagersDriver } from "../src/engine/drivers/packageManagers/driver.ts";
import { trashProposal } from "../src/engine/drivers/shared/proposals.ts";
import { ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { CloudEvictor, NEEDS_TOOLS } from "../src/engine/evictor.ts";
import type { PathStat } from "../src/engine/host.ts";
import { at, HOME } from "./support/constants.ts";
import { probes } from "./support/engine.ts";
import { checkGuards, machine, proposalsOf, surveyOf } from "./support/engineWorld.ts";
import { guardCoverage } from "./support/guardStops.ts";
import { configFile } from "./support/world.ts";
import { localPlaces } from "../src/system/Places.ts";

const drive = at("Library/Mobile Documents/com~apple~CloudDocs");
const oneDrive = at("Library/CloudStorage/OneDrive-Acme");
const legacy = at("Acme Dropbox");
const driveCache = at("Library/Application Support/Google/DriveFS");

// In iCloud Drive's Photos: an idle file, a recent one, an idle pinned one
// and one too small to bother; in OneDrive's Team folder, an idle film.
const photos = `${drive}/Photos`;
const oldPhoto = `${photos}/old.jpg`;
const newPhoto = `${photos}/new.jpg`;
const pinnedPhoto = `${photos}/pinned.jpg`;
const film = `${oneDrive}/Team/film.mov`;
const LONG_AGO = "2030-01-01 00:00:00 +0000";
const LATELY = "2033-05-01 00:00:00 +0000";
const fileStat: PathStat = {
  kind: "file",
  bytes: 1,
  modified: EpochSeconds.make(1_800_000_000),
  accessed: EpochSeconds.make(1_800_000_000),
  device: 1,
  inode: 1,
};
const MDLS_DATES = "mdls -raw -nullMarker  -name kMDItemDateAdded -name kMDItemLastUsedDate";
const MDLS_UPLOADS =
  "/usr/bin/mdls -raw -nullMarker  -name kMDItemIsUploaded -name kMDItemIsUploading";
const idleAnswers = {
  [`du -a -k -x ${photos}`]: [
    `5000\t${oldPhoto}`,
    `3000\t${newPhoto}`,
    `2000\t${pinnedPhoto}`,
    `10\t${photos}/note.txt`,
    `10010\t${photos}`,
  ].join("\n"),
  [`${MDLS_DATES} ${oldPhoto} ${newPhoto} ${pinnedPhoto}`]: [
    LONG_AGO,
    LONG_AGO,
    LONG_AGO,
    LATELY,
    LONG_AGO,
    LONG_AGO,
  ].join("\0"),
  [`${MDLS_UPLOADS} ${oldPhoto} ${pinnedPhoto}`]: "1\u00000\u00001\u00000",
  [`/usr/bin/xattr ${oldPhoto} ${pinnedPhoto} ${photos} ${drive}`]: `${pinnedPhoto}: com.apple.fileprovider.pinned#PX\n${oldPhoto}: com.apple.lastuseddate#PS\n`,
  [`du -a -k -x ${oneDrive}`]: `8000\t${film}\n8000\t${oneDrive}/Team\n8000\t${oneDrive}\n`,
  [`${MDLS_DATES} ${film}`]: `${LONG_AGO}\u0000${LONG_AGO}`,
  [`${MDLS_UPLOADS} ${film}`]: "1\u00000",
  [`/usr/bin/xattr ${film} ${oneDrive}/Team ${oneDrive}`]: "",
};

const world = {
  drivers: [cloudDriver, packageManagersDriver],
  host: {
    answers: {
      [`du -A -k -s -x ${oneDrive}`]: `16000000\t${oneDrive}\n`,
      ...idleAnswers,
    },
    stats: Object.fromEntries(
      [oldPhoto, newPhoto, pinnedPhoto, film].map((path) => [path, fileStat]),
    ),
    links: {
      [`${drive}/Desktop`]: at("Desktop"),
      [`${drive}/Documents`]: at("Documents"),
    },
    texts: {
      [at(".dropbox/info.json")]: JSON.stringify({
        business: { path: legacy, host: 1 },
        personal: { path: at("Library/CloudStorage/Dropbox") },
      }),
    },
    folders: {
      [at("Library/CloudStorage")]: ["OneDrive-Acme", ".DS_Store"],
      [oneDrive]: ["Report.docx"],
      [at("Library/Mobile Documents")]: ["com~apple~CloudDocs"],
      [drive]: ["Photos", "Notes", "Desktop", "Documents", ".Trash"],
      [at("Desktop")]: ["todo.txt"],
      [at("Documents")]: ["repo"],
      [at("Documents/repo")]: [".npm"],
      [legacy]: ["Team"],
      [driveCache]: ["content_cache"],
    },
  },
  sizes: {
    [oneDrive]: 4_000_000_000,
    [`${drive}/Photos`]: 2_000,
    [`${drive}/Notes`]: 0,
  },
};

describe("measuring without downloading", () => {
  test("du -A's first field is kilobytes of logical size", () => {
    assert.equal(apparentBytes("16000000\t/x\n"), 16_000_000 * 1024);
    assert.equal(apparentBytes("du: /x: Operation not permitted"), null);
  });

  test("what is not local is in the cloud only, never below zero", () => {
    assert.deepEqual(footprint(5, 12), { localBytes: 5, cloudOnlyBytes: 7 });
    assert.deepEqual(footprint(12, 5), { localBytes: 12, cloudOnlyBytes: 0 });
  });

  test("a provider's notice says what is on this Mac and what only in the cloud", async () => {
    const surveyed = await surveyOf(world);
    const [onedrive] = proposalsOf(surveyed, "Notice", "oneDrive");
    assert.ok(onedrive?.why.startsWith("4.0 GB on this Mac, at least 12.4 GB in the cloud only."));
    assert.equal(onedrive?.effect._tag, "ReportOnly");
  });
});

describe("iCloud Drive", () => {
  test("only idle, uploaded copies not kept on this device are evicted, per item, never ticked", async () => {
    const evictions = proposalsOf(await surveyOf(world), "EvictDownloads");
    assert.deepEqual(
      evictions.map((one) => one.targets[0]),
      [photos],
    );
    const [found] = evictions;
    assert.deepEqual(found?.effect, { _tag: "Evict", paths: [oldPhoto] });
    assert.deepEqual(found?.frees, { _tag: "Known", bytes: 5000 * 1024 });
    assert.equal(found?.risk, "Low");
    assert.equal(found?.regenerates, "Redownloaded");
    assert.ok(found?.guards.some((guard) => guard._tag === "CloudSynced"));
    assert.equal(found?.consent, "Required");
    // Offline, an evicted file cannot be opened: never ticked in advance.
    assert.equal(found?.preselect, false);
  });

  test("cloud.idle_days decides what is idle", async () => {
    const config = resolveConfig({ ...configFile, cloud: { idle_days: 3650 } }, HOME);
    const surveyed = await surveyOf({ ...world, config });
    assert.deepEqual(proposalsOf(surveyed, "EvictDownloads"), []);
  });

  test("when Spotlight cannot tell whether a file is uploaded, nothing is evicted", async () => {
    const answers = Object.fromEntries(
      Object.entries(world.host.answers).filter(([argv]) => !argv.startsWith(MDLS_UPLOADS)),
    );
    const surveyed = await surveyOf({ ...world, host: { ...world.host, answers } });
    assert.deepEqual(proposalsOf(surveyed, "EvictDownloads"), []);
  });

  test("an eviction waits while iCloud has not uploaded the item", async () => {
    const surveyed = await surveyOf(world);
    const [found] = proposalsOf(surveyed, "EvictDownloads");
    assert.ok(found);
    const verdict = await Effect.runPromise(
      cloudDriver
        .verify(found, { map: surveyed.map, home: HOME, running: [], attended: true })
        .pipe(
          Effect.provide(
            Layer.merge(machine(world), probes({ unsynced: (paths) => Effect.succeed(paths) })),
          ),
        ),
    );
    assert.equal(verdict._tag, "Stop");
  });

  test("Desktop and Documents are sealed when iCloud keeps them", async () => {
    const surveyed = await surveyOf(world);
    assert.equal(surveyed.map.claims.get(at("Documents"))?.boundary, "Sealed");
    assert.equal(surveyed.map.claims.get(at("Desktop"))?.owner.key, "icloud");
  });
});

describe("File Provider domains", () => {
  const ready = { ...world, evictor: CloudEvictor.fixed({}) };

  test("idle local copies are evicted per top-level folder, never ticked, with the pin check", async () => {
    const evictions = proposalsOf(await surveyOf(ready), "EvictDownloads", "oneDrive");
    assert.deepEqual(
      evictions.map((one) => [one.targets[0], one.effect, one.frees, one.risk, one.preselect]),
      [
        [
          `${oneDrive}/Team`,
          { _tag: "Evict", paths: [film] },
          { _tag: "Known", bytes: 8000 * 1024 },
          "Low",
          false,
        ],
      ],
    );
    assert.equal(evictions[0]?.regenerates, "Redownloaded");
    assert.equal(evictions[0]?.consent, "Required");
    // In its graph the folder is a node under the domain's; evicting acts in
    // it, never removing it whole; it is Safe and due.
    const found = evictions[0] ?? assert.fail();
    assert.deepEqual(found.node, { id: `part:${oneDrive}/Team`, whole: false });
    assert.equal(safetyOf(found), "Safe");
    assert.equal(isDue(found), true);
    assert.deepEqual(
      evictions[0]?.guards.map((guard) => guard._tag),
      ["CloudSynced", "NoOpenHandles", "NotModifiedSince", "SameMedium"],
    );
  });

  test("without a compiler they are reported, saying why, with their bytes and the folder to open", async () => {
    const surveyed = await surveyOf(world);
    assert.deepEqual(proposalsOf(surveyed, "EvictDownloads", "oneDrive"), []);
    const notices = proposalsOf(surveyed, "Notice", "oneDrive").filter((one) =>
      one.id.endsWith("#idle"),
    );
    assert.deepEqual(
      notices.map((one) => [one.targets[0], one.frees, one.effect._tag]),
      [[`${oneDrive}/Team`, { _tag: "Known", bytes: 8000 * 1024 }, "ReportOnly"]],
    );
    const effect = notices[0]?.effect;
    assert.equal(effect?._tag === "ReportOnly" ? effect.open : null, `${oneDrive}/Team`);
    assert.match(notices[0]?.why ?? "", /untouched for 90 days or more/);
  });

  test("verify stops when nothing here can evict any more", async () => {
    const surveyed = await surveyOf(ready);
    const [found] = proposalsOf(surveyed, "EvictDownloads", "oneDrive");
    assert.ok(found);
    const verdict = await Effect.runPromise(
      cloudDriver
        .verify(found, { map: surveyed.map, home: HOME, running: [], attended: true })
        .pipe(
          Effect.provide(
            Layer.merge(
              machine({ ...world, evictor: CloudEvictor.unavailable(NEEDS_TOOLS) }),
              probes(),
            ),
          ),
        ),
    );
    assert.deepEqual(verdict, { _tag: "Stop", reasons: [NEEDS_TOOLS] });
  });

  test("executing frees what was measured gone, and says which files were kept and why", async () => {
    const [found] = proposalsOf(await surveyOf(ready), "EvictDownloads", "oneDrive");
    assert.ok(found);
    const evicted = AbsolutePath.make(film);
    const other = AbsolutePath.make(`${oneDrive}/Team/other.mov`);
    const two = {
      ...found,
      effect: { _tag: "Evict" as const, paths: [evicted, other] as const },
    };
    const asked: Array<AbsolutePath> = [];
    const evictor = CloudEvictor.fixed(
      {
        [evicted]: { _tag: "Freed", path: evicted, bytes: 4096 },
        [other]: { _tag: "Kept", path: other, reason: "in use" },
      },
      asked,
    );
    const outcome = await Effect.runPromise(
      cloudDriver.execute(two).pipe(Effect.provide(machine({ ...world, evictor }))),
    );
    assert.deepEqual(asked, [evicted, other]);
    assert.deepEqual(outcome, { freed: { _tag: "Measured", bytes: 4096 }, note: "1 kept: in use" });
  });
});

describe("Sealed boundaries", () => {
  test("another driver's claim inside a cloud folder is rejected", async () => {
    const surveyed = await surveyOf({
      ...world,
      host: {
        ...world.host,
        env: { PLAYWRIGHT_BROWSERS_PATH: `${oneDrive}/browsers` },
        folders: { ...world.host.folders, [`${oneDrive}/browsers`]: ["chromium-1"] },
      },
    });
    assert.ok(
      [...surveyed.map.claims.values()].every(
        (one) => !one.path.startsWith(`${oneDrive}/`) || one.owner.driver === "cloud",
      ),
    );
    assert.ok(!surveyed.proposals.some((one) => one.owner.key === "playwright"));
  });

  test("the engine refuses a Trash into a cloud folder, whoever proposes it", async () => {
    const surveyed = await surveyOf(world);
    const proposal = trashProposal([AbsolutePath.make(`${oneDrive}/Report.docx`)], {
      owner: { driver: DriverId.make("packageManagers"), key: OwnerKey.make("npm"), label: "npm" },
      kind: ActionKind.make("TrashContents"),
      frees: { _tag: "Known", bytes: Bytes.make(1) },
      risk: "Low",
      regenerates: "Rebuilt",
      guards: [],
      facts: {},
      why: "",
    });
    assert.match(
      refusal(proposal, surveyed.map, { home: HOME, running: [] }, localPlaces(HOME)) ?? "",
      /cloud folder/,
    );
  });

  test("nothing the cloud driver proposes deletes", async () => {
    const cloud = (await surveyOf(world)).proposals.filter((one) => one.owner.driver === "cloud");
    assert.ok(
      cloud.every((one) => one.effect._tag === "ReportOnly" || one.effect._tag === "Evict"),
    );
  });
});

// What the cloud driver scans as config.json says (owner decision 2026-12-08): by default File
// Provider's folders only; `cloud.media` may add this disk, where the legacy Dropbox folder and
// Google Drive's cache are.
const scanning = (cloud: object) => ({
  ...world,
  host: {
    ...world.host,
    scans: resolveConfig({ ...configFile, cloud }, HOME).scans,
  },
});

// Something is planned at or under the folder.
const plansIn = (surveyed: Awaited<ReturnType<typeof surveyOf>>, folder: string) =>
  surveyed.proposals.some((one) => one.targets.some((path) => path.startsWith(folder)));

describe("where the cloud driver scans", () => {
  test("by default File Provider's folders: Google Drive's cache on this disk is not its, the legacy Dropbox folder stays sealed with nothing planned there", async () => {
    const surveyed = await surveyOf(scanning({}));
    assert.notEqual(surveyed.map.claims.get(driveCache)?.owner.driver, "cloud");
    assert.equal(surveyed.map.claims.get(legacy)?.boundary, "Sealed");
    assert.ok(!surveyed.proposals.some((one) => one.targets.includes(legacy)));
    assert.ok(surveyed.proposals.some((one) => one.targets.includes(oneDrive)));
  });

  test("with this disk chosen, Google Drive's cache is its and the legacy folder gets its notice", async () => {
    const surveyed = await surveyOf(scanning({ media: ["FileProvider", "Local"] }));
    assert.equal(surveyed.map.claims.get(driveCache)?.owner.driver, "cloud");
    assert.ok(surveyed.proposals.some((one) => one.targets.includes(legacy)));
  });

  test("with only this disk chosen, nothing in File Provider's folders is planned", async () => {
    const surveyed = await surveyOf(scanning({ media: ["Local"] }));
    assert.ok(!plansIn(surveyed, oneDrive));
    assert.match(
      surveyed.refused.find((one) => one.proposal.targets.includes(oneDrive))?.reason ?? "",
      /is on a cloud folder \(File Provider\).*, where Cloud folders is not set to scan/,
    );
  });
});

describe("legacy Dropbox", () => {
  test("folders outside File Provider are sealed for Dropbox", async () => {
    const surveyed = await surveyOf(world);
    assert.equal(surveyed.map.claims.get(legacy)?.boundary, "Sealed");
    assert.equal(surveyed.map.claims.get(legacy)?.owner.key, "dropbox");
  });

  test("info.json's File Provider folder is not a legacy one", () => {
    const said = JSON.stringify({ personal: { path: "/Users/x/Library/CloudStorage/Dropbox" } });
    assert.deepEqual(dropboxFolders(said), []);
    assert.deepEqual(dropboxFolders("not json"), []);
  });
});

describe("law GD1: every guard the driver plans stops its step", () => {
  const coverage = guardCoverage(cloudDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    await checkGuards(coverage, world);
  });
});
