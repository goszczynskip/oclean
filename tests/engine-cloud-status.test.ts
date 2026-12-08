// What a cloud file's status and last use are read from, without opening it:
// Spotlight's upload status (two values per file, or could-not-tell), the
// pinned attribute on the file or a folder above it in its cloud folder, the
// files `du -a` lists with local blocks, and the last use (Spotlight's, with
// the last change; else change, access and when added, never a folder's
// access). The macOS probe judges CloudSynced from the same.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { AbsolutePath, EpochSeconds } from "../src/domain/primitives.ts";
import { AppInventory } from "../src/engine/drivers/appFootprint/inventory.ts";
import { localFiles, MIN_FILE_BYTES } from "../src/engine/drivers/cloud/idle.ts";
import {
  cloudAncestors,
  keptOnDevice,
  notUploaded,
  pinnedAmong,
} from "../src/engine/drivers/cloud/status.ts";
import {
  lastActivity,
  parseSpotted,
  spotlightDate,
} from "../src/engine/drivers/shared/lastUsed.ts";
import { evaluateAll } from "../src/engine/guardEval.ts";
import type { PathStat } from "../src/engine/host.ts";
import { macGuardProbes, type Runner } from "../src/engine/macos/guardProbes.ts";
import { resolveOwnership } from "../src/engine/ownership.ts";
import { HOME, lib } from "./support/constants.ts";
import { Places } from "../src/system/Places.ts";

const p = (path: string) => AbsolutePath.make(path);
const drive = lib("Mobile Documents/com~apple~CloudDocs");
const domain = lib("CloudStorage/OneDrive-Acme");
const a = p(`${drive}/Photos/a.jpg`);
const b = p(`${drive}/Photos/b.jpg`);

describe("cloud status", () => {
  test("uploaded means 1 and not uploading; a short answer cannot tell", () => {
    assert.deepEqual(notUploaded([a, b], "1\u00000\u00001\u00001\u0000"), [b]);
    assert.deepEqual(notUploaded([a, b], "1\u00000\u0000\u00000"), [b]);
    assert.equal(notUploaded([a, b], "1\u00000"), null);
  });

  test("the folders above a file stop at its cloud folder's root", () => {
    assert.deepEqual(cloudAncestors(a), [p(`${drive}/Photos`), p(drive)]);
    assert.deepEqual(cloudAncestors(p(`${domain}/Team/x/film.mov`)), [
      p(`${domain}/Team/x`),
      p(`${domain}/Team`),
      p(domain),
    ]);
  });

  test("pinned: by its attribute, on the file or a folder above it; one path prints names alone", () => {
    const said = `${b}: com.apple.lastuseddate#PS\n${drive}/Photos: com.apple.fileprovider.pinned#PX\n`;
    const pinned = pinnedAmong([a, b, p(`${drive}/Photos`)], said);
    assert.deepEqual([...pinned], [p(`${drive}/Photos`)]);
    assert.deepEqual(keptOnDevice([a, b], pinned), [a, b]);
    assert.deepEqual([...pinnedAmong([a], "com.apple.fileprovider.pinned#PX\n")], [a]);
    assert.deepEqual([...pinnedAmong([a], "com.apple.lastuseddate#PS\n")], []);
  });

  test("du -a: files with local blocks, big enough; folders and small files are not", () => {
    const kilobytes = Math.ceil(MIN_FILE_BYTES / 1024);
    const said = [
      `${kilobytes}\t${a}`,
      `1\t${b}`,
      `${kilobytes + 1}\t${drive}/Photos`,
      "du: /x: Operation not permitted",
    ].join("\n");
    assert.deepEqual(localFiles(said), [{ path: a, bytes: kilobytes * 1024 }]);
  });
});

const stat = (kind: PathStat["kind"], modified: number, accessed: number): PathStat => ({
  kind,
  bytes: 1,
  modified: EpochSeconds.make(modified),
  accessed: EpochSeconds.make(accessed),
  device: 1,
  inode: 1,
});

describe("last use", () => {
  test("Spotlight's last use with the last change; else change, access and when added", () => {
    const used = EpochSeconds.make(500);
    assert.equal(lastActivity(stat("file", 100, 900), { lastUsed: used, added: null }), 500);
    assert.equal(lastActivity(stat("file", 700, 900), { lastUsed: used, added: null }), 700);
    assert.equal(lastActivity(stat("file", 100, 900), { lastUsed: null, added: null }), 900);
    assert.equal(
      lastActivity(stat("file", 100, 50), { lastUsed: null, added: EpochSeconds.make(300) }),
      300,
    );
    // Listing a folder moves its access time: it says nothing.
    assert.equal(lastActivity(stat("directory", 100, 900), { lastUsed: null, added: null }), 100);
  });

  test("mdls' dates, two per path in alphabetical order; a short answer cannot tell", () => {
    assert.equal(spotlightDate("2033-05-08 03:33:20 +0000"), 1_999_136_000);
    assert.equal(spotlightDate(""), null);
    assert.equal(spotlightDate("(null)"), null);
    const said = "2033-05-08 03:33:20 +0000\u0000\u0000\u00002033-05-08 03:33:20 +0000";
    assert.deepEqual(
      parseSpotted([a, b], said),
      new Map([
        [a, { added: 1_999_136_000, lastUsed: null }],
        [b, { added: null, lastUsed: 1_999_136_000 }],
      ]),
    );
    assert.equal(parseSpotted([a, b], "x"), null);
  });
});

const judge = (answers: Readonly<Record<string, string>>) => {
  const runner: Runner = ([command]) =>
    Effect.succeed(
      answers[command] === undefined
        ? { _tag: "Failed", message: "not scripted" }
        : { _tag: "Exited", code: 0, stdout: answers[command] },
    );
  return Effect.runPromise(
    evaluateAll([{ _tag: "CloudSynced", paths: [a, b] }], {
      map: resolveOwnership([], []),
      home: HOME,
      running: [],
      attended: false,
    }).pipe(
      Effect.provide(
        macGuardProbes(runner).pipe(
          Layer.provide(
            Layer.merge(AppInventory.fixed({ bundles: [], complete: true }), Places.local(HOME)),
          ),
        ),
      ),
    ),
  );
};

describe("the CloudSynced probe on macOS", () => {
  test("uploaded and not pinned passes; pinned stops; no answer cannot tell", async () => {
    const uploaded = "1\u00000\u00001\u00000";
    assert.deepEqual(await judge({ "/usr/bin/mdls": uploaded, "/usr/bin/xattr": "" }), {
      _tag: "Go",
    });
    assert.deepEqual(
      await judge({
        "/usr/bin/mdls": uploaded,
        "/usr/bin/xattr": `${b}: com.apple.fileprovider.pinned#PX\n`,
      }),
      { _tag: "Stop", reasons: [`not synced: ${b}`] },
    );
    assert.deepEqual(await judge({ "/usr/bin/xattr": "" }), {
      _tag: "Stop",
      reasons: ["could not tell: iCloud"],
    });
  });
});
