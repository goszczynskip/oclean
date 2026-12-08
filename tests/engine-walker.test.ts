// The walker over real folders (du -x): sizes nested paths in one walk, says
// Missing for what is not there and Unreadable (never 0) for what may not be
// opened, reuses a kept size while the folder's fingerprint is the same, and
// keeps only complete sizes. Mounts are read from `mount`'s lines, whose
// splits are settled by which candidate is a mount point. The residual claims
// the folders looked at, this user's temporary folder among them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, test } from "vitest";
import { Effect, Layer } from "effect";
import type { CachedSize } from "../src/domain/measure.ts";
import { AbsolutePath, Bytes, EpochSeconds, Sha256Hex } from "../src/domain/primitives.ts";
import { ownTempRoot } from "../src/engine/drivers/residual/driver.ts";
import { mountLineCandidates } from "../src/domain/mountLines.ts";
import { pickMount } from "../src/system/mountTable.ts";
import { localPlaces, Places } from "../src/system/Places.ts";
import { Walker } from "../src/engine/walker.ts";
import { duWalker, groups, type SizeCacheApi } from "../src/engine/walkerDu.ts";
import { fingerprint } from "../src/system/fingerprint.ts";

const root = AbsolutePath.make(mkdtempSync(join(tmpdir(), "mac-cleanup-walker-")));
const at = (relative: string) => AbsolutePath.make(join(root, relative));
const now = EpochSeconds.make(2_000_000_000);

const KB = 1024;
mkdirSync(at("a/b"), { recursive: true });
writeFileSync(at("a/one"), Buffer.alloc(64 * KB));
writeFileSync(at("a/b/two"), Buffer.alloc(128 * KB));
mkdirSync(at("locked"));
chmodSync(at("locked"), 0o000);

afterAll(() => {
  chmodSync(at("locked"), 0o755);
  rmSync(root, { recursive: true, force: true });
});

const recorded: Array<CachedSize> = [];
const cacheOf = (known: ReadonlyArray<CachedSize> = []): SizeCacheApi => ({
  known: Effect.succeed(new Map(known.map((one) => [one.path, one]))),
  record: (sizes) => Effect.sync(() => void recorded.push(...sizes)),
});

// A size cache over `kept`, which it adds to.
const keepingIn = (kept: Array<CachedSize>): SizeCacheApi => ({
  known: Effect.sync(() => new Map(kept.map((one) => [one.path, one]))),
  record: (sizes) => Effect.sync(() => void kept.push(...sizes)),
});

const sizeWith = (cache: SizeCacheApi, paths: ReadonlyArray<AbsolutePath>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* Walker).size(paths);
    }).pipe(Effect.provide(duWalker(root, cache, now).pipe(Layer.provide(Places.local(root))))),
  );

describe("the walker", () => {
  test("sizes nested paths in one walk; missing and unreadable say so", async () => {
    recorded.length = 0;
    const sizes = await sizeWith(cacheOf(), [at("a"), at("a/b"), at("gone"), at("locked")]);
    const a = sizes.get(at("a"));
    const b = sizes.get(at("a/b"));
    assert.equal(a?._tag, "Measured");
    assert.equal(b?._tag, "Measured");
    assert.ok(a?._tag === "Measured" && b?._tag === "Measured" && a.bytes > b.bytes);
    assert.ok(b?._tag === "Measured" && b.bytes >= 128 * KB);
    assert.deepEqual(sizes.get(at("gone")), { _tag: "Missing" });
    assert.equal(sizes.get(at("locked"))?._tag, "Unreadable");
    // Complete sizes are kept with the root's fingerprint.
    assert.deepEqual(recorded.map((one) => one.path).toSorted(), [at("a"), at("a/b")]);
  });

  test("a kept size is reused while the fingerprint is the same and it is young", async () => {
    const print = await Effect.runPromise(fingerprint(localPlaces(root), at("a")));
    assert.ok(print !== null);
    const kept = (path: AbsolutePath, bytes: number, measuredAt = now - 60): CachedSize => ({
      path,
      fingerprint: print,
      bytes: Bytes.make(bytes),
      measuredAt: EpochSeconds.make(measuredAt),
    });
    const fresh = await sizeWith(cacheOf([kept(at("a"), 7), kept(at("a/b"), 3)]), [
      at("a"),
      at("a/b"),
    ]);
    assert.deepEqual(fresh.get(at("a")), { _tag: "Measured", bytes: 7, complete: true });
    const stale = await sizeWith(
      cacheOf([kept(at("a"), 7, now - 10 * 86_400), kept(at("a/b"), 3)]),
      [at("a"), at("a/b")],
    );
    assert.notDeepEqual(stale.get(at("a")), { _tag: "Measured", bytes: 7, complete: true });
    const other = await sizeWith(
      cacheOf([{ ...kept(at("a"), 7), fingerprint: Sha256Hex.make("0".repeat(64)) }]),
      [at("a")],
    );
    assert.notDeepEqual(other.get(at("a")), { _tag: "Measured", bytes: 7, complete: true });
  });

  test("a root holding many paths is walked per child: the same size, and an unchanged child is kept", async () => {
    const children = Array.from({ length: 20 }, (_, n) => at(`wide/p${n}`));
    for (const child of children) {
      mkdirSync(join(child, "inner"), { recursive: true });
      writeFileSync(join(child, "inner", "data"), Buffer.alloc(16 * KB));
    }
    writeFileSync(at("wide/loose"), Buffer.alloc(8 * KB));
    const asked = [at("wide"), ...children];
    const kept: Array<CachedSize> = [];
    const keeping = keepingIn(kept);
    const first = await sizeWith(keeping, asked);
    const whole =
      Number(
        execFileSync("du", ["-k", "-x", "-d", "0", at("wide")], { encoding: "utf8" }).split(
          "\t",
        )[0],
      ) * KB;
    assert.deepEqual(first.get(at("wide")), { _tag: "Measured", bytes: whole, complete: true });
    // Each child was walked and kept on its own.
    const keptPaths = new Set(kept.map((one) => one.path));
    assert.ok(children.every((child) => keptPaths.has(child)));
    // One child changes: only it is walked again.
    writeFileSync(join(children[3] ?? at("wide"), "inner", "more"), Buffer.alloc(32 * KB));
    const before = kept.length;
    const second = await sizeWith(keeping, asked);
    const walkedAgain = kept.slice(before).map((one) => one.path);
    assert.ok(
      walkedAgain.every((path) => path.startsWith(children[3] ?? "")),
      walkedAgain.join(", "),
    );
    const grown = second.get(at("wide"));
    assert.ok(grown?._tag === "Measured" && grown.bytes >= whole + 32 * KB);
  });

  test("a folder that cannot be read whole makes only the sizes at or above it lower bounds", async () => {
    const children = Array.from({ length: 20 }, (_, n) => at(`mixed/p${n}`));
    for (const child of children) mkdirSync(child, { recursive: true });
    const blocked = at("mixed/p0/secret");
    mkdirSync(blocked);
    chmodSync(blocked, 0o000);
    try {
      const sizes = await sizeWith(cacheOf(), [at("mixed"), ...children]);
      const completeOf = (path: AbsolutePath) => {
        const sized = sizes.get(path);
        return sized?._tag === "Measured" ? sized.complete : null;
      };
      assert.equal(completeOf(at("mixed")), false);
      assert.equal(completeOf(at("mixed/p0")), false);
      assert.ok(children.slice(1).every((child) => completeOf(child) === true));
    } finally {
      chmodSync(blocked, 0o755);
    }
  });

  test("groups: the outermost paths, each with every path inside it, however deep", () => {
    assert.deepEqual(groups([p("/r/a/b"), p("/r"), p("/r/1/2/3/4/5/6"), p("/s"), p("/s2")]), [
      { root: p("/r"), inner: [p("/r/1/2/3/4/5/6"), p("/r/a/b")] },
      { root: p("/s"), inner: [] },
      { root: p("/s2"), inner: [] },
    ]);
  });

  test("a path deeper than a walk goes is reached per child: walked once, kept on its own", async () => {
    const deep = at("deep/x/y/z/w/v");
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, "data"), Buffer.alloc(32 * KB));
    mkdirSync(at("deep/sibling"), { recursive: true });
    writeFileSync(at("deep/sibling/data"), Buffer.alloc(16 * KB));
    const kept: Array<CachedSize> = [];
    const sizes = await sizeWith(keepingIn(kept), [at("deep"), deep]);
    const whole =
      Number(
        execFileSync("du", ["-k", "-x", "-d", "0", at("deep")], { encoding: "utf8" }).split(
          "\t",
        )[0],
      ) * KB;
    assert.deepEqual(sizes.get(at("deep")), { _tag: "Measured", bytes: whole, complete: true });
    const v = sizes.get(deep);
    assert.ok(v?._tag === "Measured" && v.complete && v.bytes >= 32 * KB);
    // The sibling and the deep path's own walk are kept apart; the deep
    // folder was not walked a second time as a group of its own.
    const keptPaths = kept.map((one) => one.path);
    assert.ok(keptPaths.includes(at("deep/sibling")));
    assert.equal(keptPaths.filter((path) => path === deep).length, 1);
  });
});

const p = (path: string) => AbsolutePath.make(path);

describe("mounts", () => {
  const deviceFs =
    "devices -- file:///Users/test/Library/Containers/x/Data/ on /Users/test/Library/Developer/CoreDevice/DeviceFS (devicefs, local, nodev)";

  test("each line's mount point and type, also when the device names a path", () => {
    assert.deepEqual(mountLineCandidates(deviceFs), [
      {
        device: "devices -- file:///Users/test/Library/Containers/x/Data/",
        path: "/Users/test/Library/Developer/CoreDevice/DeviceFS",
        fsType: "devicefs",
        flags: ["local", "nodev"],
      },
    ]);
    assert.deepEqual(mountLineCandidates("garbage"), []);
  });

  test("a line that splits two ways is settled by which path is a mount point", async () => {
    const line = "/dev/disk9 on /Volumes/a on /b (apfs, local)";
    assert.equal(mountLineCandidates(line).length, 2);
    const devices: Record<string, number> = {
      "/Volumes/a on /b": 9,
      "/Volumes": 1,
      "/b": 1,
      "/": 1,
    };
    const found = await pickMount(mountLineCandidates(line), async (path) => devices[path] ?? null);
    assert.deepEqual(found, {
      device: "/dev/disk9",
      path: "/Volumes/a on /b",
      fsType: "apfs",
      flags: ["local"],
    });
  });
});

describe("the residual", () => {
  test("this user's own temporary folder is TMPDIR's parent, under /private", () => {
    assert.equal(ownTempRoot("/var/folders/xy/abc123/T/"), "/private/var/folders/xy/abc123");
    assert.equal(ownTempRoot("/tmp"), null);
    assert.equal(ownTempRoot(), null);
  });
});
