// Law C1 (Host.changedSince, src/engine/newest.ts): an item counts as changed since a time when
// it, or anything a bounded look finds inside it, changed its content (mtime) or its status
// (ctime) after that time. A move into a folder keeps an item's mtime and sets its ctime, so an
// item moved in counts as changed when it was moved; an item that is gone, or a tree too big to
// look at, cannot be told (null). Authority: owner decision 2026-12-05 (the eval's mtime/ctime
// ambiguity becomes one seam). Limits: the live filesystem cannot backdate ctime, so "unchanged"
// is shown with a time after now.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { afterAll, beforeAll, describe, test } from "vitest";
import { AbsolutePath, EpochSeconds } from "../src/domain/primitives.ts";
import { Host } from "../src/engine/host.ts";
import { newestChange, newestChangeOrMove, newestFolderChange } from "../src/engine/newest.ts";
import { lastUses } from "../src/engine/drivers/shared/lastUsed.ts";
import { macOnly } from "./support/macOnly.ts";
import { localPlaces, Places } from "../src/system/Places.ts";

let root = "";
const local = localPlaces(AbsolutePath.make("/"));
const LONG_AGO = new Date("2001-01-01T00:00:00Z");
const nowSeconds = () => EpochSeconds.make(Math.floor(Date.now() / 1000));

const changedSince = (path: string, since: number) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* Host).changedSince(AbsolutePath.make(path), EpochSeconds.make(since));
    }).pipe(Effect.provide(Host.live.pipe(Layer.provide(Places.local(AbsolutePath.make("/")))))),
  );

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "oclean-changed-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("law C1: changed since", () => {
  test("a file moved in with an old mtime counts as changed when it was moved", async () => {
    const elsewhere = join(root, "elsewhere.dmg");
    await writeFile(elsewhere, "x");
    await utimes(elsewhere, LONG_AGO, LONG_AGO);
    const moved = join(root, "Setup.dmg");
    await rename(elsewhere, moved);
    const hourAgo = nowSeconds() - 3600;
    const content = await Effect.runPromise(
      newestChange(local, AbsolutePath.make(moved), { entries: 10, depth: 2, timeMs: 1000 }),
    );
    assert.ok(content !== null && content < hourAgo, "its content is as old as it was");
    assert.equal(await changedSince(moved, hourAgo), true);
  });

  test("a folder counts as changed when something inside it was moved in", async () => {
    const folder = join(root, "tool");
    await mkdir(join(folder, "bin"), { recursive: true });
    await writeFile(join(folder, "bin", "run"), "x");
    assert.equal(await changedSince(folder, nowSeconds() - 3600), true);
  });

  test("nothing changed after a time: not changed", async () => {
    const file = join(root, "old.pdf");
    await writeFile(file, "x");
    assert.equal(await changedSince(file, nowSeconds() + 3600), false);
  });

  test("a path that is gone, or a tree past the budget, cannot be told", async () => {
    assert.equal(await changedSince(join(root, "gone"), 0), null);
    const big = join(root, "big");
    await mkdir(big);
    await Promise.all(Array.from({ length: 5 }, (_, n) => writeFile(join(big, `f${n}`), "x")));
    const over = await Effect.runPromise(
      newestChangeOrMove(local, AbsolutePath.make(big), { entries: 3, depth: 2, timeMs: 1000 }),
    );
    assert.equal(over, null);
  });
});

// Law C2 (owner report 2026-12-05, run 1 steps 146–152): a plain file carrying what a browser
// puts on a download (com.apple.quarantine) is told: its last use and whether it changed.
describe("law C2: a downloaded file is told", () => {
  macOnly("xattr writes com.apple.quarantine and Spotlight's mdls reads the dates")(
    "files with com.apple.quarantine have a last use and a change time",
    async () => {
      const names = ["Archive.zip", "Hex.dmg", "RWS 23-11-2025 18-14-28.zip"];
      const paths = names.map((name) => AbsolutePath.make(join(root, name)));
      for (const path of paths) {
        await writeFile(path, "x");
        await utimes(path, LONG_AGO, LONG_AGO);
        execFileSync("xattr", ["-w", "com.apple.quarantine", "0083;6560a2f1;Safari;", path]);
      }
      const uses = await Effect.runPromise(
        lastUses(paths).pipe(
          Effect.provide(Host.live.pipe(Layer.provide(Places.local(AbsolutePath.make("/"))))),
        ),
      );
      assert.deepEqual(
        paths.filter((path) => !uses.has(path)),
        [],
      );
      for (const path of paths) assert.equal(await changedSince(path, nowSeconds() + 3600), false);
    },
  );
});

// Law C3 (owner report 2026-12-05, run 1 steps 153 and 161: Endel's containers of 2024, "changed
// since it was planned"): a time an app stamps in the future (an expiry on its cache) is no
// change; the file last changed when it was stamped.
describe("law C3: a stamped future is no change", () => {
  test("a cache stamped 2037 counts as changed when it was written, not after", async () => {
    const container = join(root, "com.endel.endel");
    const cache = join(container, "Data", "Documents", "com.endel.persistent_cache");
    await mkdir(cache, { recursive: true });
    const png = join(cache, "FA770352F27511F495A1161A0210B20D.png");
    await writeFile(png, "x");
    const stamped = new Date("2037-12-14T00:00:00Z");
    await utimes(png, stamped, stamped);
    const after = nowSeconds() + 60;
    const budget = { entries: 100, depth: 8, timeMs: 1000 };
    const exact = await Effect.runPromise(
      newestChange(local, AbsolutePath.make(container), budget),
    );
    const folders = await Effect.runPromise(
      newestFolderChange(local, AbsolutePath.make(container), budget),
    );
    assert.ok(exact !== null && exact <= after, `newest change ${exact} is not in the future`);
    assert.ok(folders !== null && folders <= after);
    assert.equal(await changedSince(png, after), false);
  });
});
