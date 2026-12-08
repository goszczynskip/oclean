// What a folder that cannot be read does to a walk (owner report 2026-12-08: OrbStack's ~/OrbStack,
// an NFS share, timed out and the whole measurement failed with "ETIMEDOUT: connection timed out,
// readdir", naming no path). On a fixture home whose file system is real but for what the test
// double says: ~/OrbStack is OrbStack's NFS share, ~/Stuck never answers, ~/Broken fails with an
// error that names no path.
// - F1: every walk completes (the walker's sizes, finding repositories, the newest change, the
//   fingerprint, the drivers' lists): the share is never read, the stuck folder is given up after
//   its medium's time, and each is listed as not scanned, once, with its path and why; a folder
//   macOS does not let it read is kept for the diagnostics with its path and code; what could not
//   be read makes the size a lower bound.
// - F2: no Host operation fails or throws, whatever a call into a folder throws or however long it
//   hangs, and what it notes names the path it was asked about.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { asyncProperty, assert as holds, constantFrom, record } from "fast-check";
import { CALL_LIMIT_MS, type MountTable } from "../src/domain/medium.ts";
import { isAtOrUnder } from "../src/domain/paths.ts";
import { AbsolutePath, EpochSeconds } from "../src/domain/primitives.ts";
import { type HostApi, hostOver } from "../src/engine/host.ts";
import { newestChange } from "../src/engine/newest.ts";
import { Walker } from "../src/engine/walker.ts";
import { duWalker } from "../src/engine/walkerDu.ts";
import { Disk } from "../src/system/Disk.ts";
import { fingerprint } from "../src/system/fingerprint.ts";
import { type FolderPort, nodePort } from "../src/system/mountTable.ts";
import {
  everywhere,
  localTable,
  Places,
  type PlacesApi,
  placesOver,
} from "../src/system/Places.ts";

const home = AbsolutePath.make(realpathSync(mkdtempSync(join(tmpdir(), "oclean-mounts-"))));
const at = (relative: string) => AbsolutePath.make(join(home, relative));
afterAll(() => rmSync(home, { recursive: true, force: true }));

mkdirSync(at("Workspace/repo/.git"), { recursive: true });
writeFileSync(at("Workspace/repo/a.txt"), Buffer.alloc(64 * 1024));
// What OrbStack's share holds, which nothing may count or read.
mkdirSync(at("OrbStack/docker/volumes"), { recursive: true });
writeFileSync(at("OrbStack/docker/volumes/big"), Buffer.alloc(4 * 1024 * 1024));
mkdirSync(at("Stuck/inside"), { recursive: true });
mkdirSync(at("Broken"), { recursive: true });
mkdirSync(at("Locked"), { recursive: true });

// OrbStack's share as `mount` prints it: "orbstack:/ on /Users/me/OrbStack (nfs, nodev, nosuid,
// mounted by me)".
const table: MountTable = {
  ...localTable(home),
  mounts: [
    ...localTable(home).mounts,
    { device: "orbstack:/", path: at("OrbStack"), fsType: "nfs", flags: ["nodev", "nosuid"] },
  ],
};

const LIMIT_MS = 50;
const limits = { ...CALL_LIMIT_MS, Local: LIMIT_MS };

// An error such as a dead NFS mount's readdir gives: no path in it.
const timedOut = () =>
  Object.assign(new Error("ETIMEDOUT: connection timed out, readdir"), { code: "ETIMEDOUT" });

// The real file system, but for the stuck and the broken folder; every path asked is recorded.
const doubled = (asked: Array<string>): FolderPort => {
  const real = nodePort(home);
  const trap =
    <A>(call: (path: string) => Promise<A>) =>
    (path: string): Promise<A> => {
      asked.push(path);
      if (isAtOrUnder(path, at("Stuck")) && path !== at("Stuck")) return new Promise(() => {});
      if (path === at("Stuck")) return call(path);
      if (isAtOrUnder(path, at("Broken"))) return Promise.reject(timedOut());
      return call(path);
    };
  return {
    table: async () => table,
    list: (dir) => {
      asked.push(dir);
      if (isAtOrUnder(dir, at("Stuck"))) return new Promise(() => {});
      if (isAtOrUnder(dir, at("Broken"))) return Promise.reject(timedOut());
      // What macOS keeps from a program without Full Disk Access.
      if (dir === at("Locked")) {
        return Promise.reject(Object.assign(new Error("EPERM"), { code: "EPERM" }));
      }
      return real.list(dir);
    },
    stat: trap(real.stat),
    realPath: trap(real.realPath),
    readText: trap(real.readText),
  };
};

const placesOf = (asked: Array<string>) =>
  placesOver(doubled(asked), table, {
    home,
    scans: [{ ...everywhere, media: ["Local"] }],
    limits,
  });

const noCache = { known: Effect.succeed(new Map()), record: () => Effect.void };

describe("F1: a walk over a home with a share that does not answer completes", () => {
  test("sizes, repositories, newest change and fingerprint: the share skipped, the rest noted", async () => {
    const asked: Array<string> = [];
    const places = placesOf(asked);
    const layer = Layer.succeed(Places, places);
    const sizes = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* Walker).size([home, at("Workspace"), at("OrbStack/docker")]);
      }).pipe(
        Effect.provide(
          duWalker(home, noCache, EpochSeconds.make(2_000_000_000)).pipe(Layer.provide(layer)),
        ),
      ),
    );
    const repos = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* Disk).findRepos([home], new Set());
      }).pipe(Effect.provide(Disk.Live.pipe(Layer.provide(layer)))),
    );
    const budget = { entries: 1_000, depth: 3, timeMs: 5_000 };
    const newest = await Effect.runPromise(newestChange(places, home, budget));
    const print = await Effect.runPromise(fingerprint(places, home));
    const listed = await Effect.runPromise(hostOver(home, null, places).list(at("OrbStack")));
    const skipped = await Effect.runPromise(places.skipped);
    const unread = await Effect.runPromise(places.unread);

    // Nothing on the share was read, by any walk.
    assert.deepEqual(
      asked.filter((path) => isAtOrUnder(path, at("OrbStack"))),
      [],
    );
    assert.deepEqual(listed, []);
    assert.deepEqual(sizes.get(at("OrbStack/docker")), { _tag: "OtherDevice" });
    // The home is measured without the share's 4 MB, as a lower bound: some of it was not read.
    const whole = sizes.get(home);
    assert.ok(whole?._tag === "Measured", JSON.stringify(whole));
    assert.ok(whole.bytes < 4 * 1024 * 1024, `the share was counted: ${whole.bytes}`);
    assert.deepEqual(sizes.get(at("Workspace"))?._tag, "Measured");
    assert.deepEqual(
      repos.map((one) => one.path),
      [at("Workspace/repo")],
    );
    // Something in the home did not answer: it cannot tell when the home last changed.
    assert.equal(newest, null);
    assert.notEqual(print, null);
    // A folder that could not be read is kept for the diagnostics, with its path and code.
    assert.deepEqual(unread, [{ path: at("Locked"), reason: "could not be read (EPERM)" }]);
    // Each place not scanned once, with its path and why.
    assert.deepEqual(skipped, [
      { path: at("Broken"), reason: "did not answer (ETIMEDOUT): not scanned" },
      { path: at("OrbStack"), reason: "is a VM share (OrbStack, nfs): no driver works there" },
      {
        path: at("Stuck"),
        reason: `did not answer within ${LIMIT_MS / 1000} s (ETIMEDOUT): not scanned`,
      },
    ]);
  });
});

// The Host's operations, each over one path.
type Operation = (host: HostApi, path: AbsolutePath) => Effect.Effect<unknown>;

const OPERATIONS: Readonly<Record<string, Operation>> = {
  list: (host, path) => host.list(path),
  exists: (host, path) => host.exists(path),
  stat: (host, path) => host.stat(path),
  device: (host, path) => host.device(path),
  readText: (host, path) => host.readText(path),
  realPath: (host, path) => host.realPath(path),
  newestChange: (host, path) => host.newestChange(path),
  changedSince: (host, path) => host.changedSince(path, EpochSeconds.make(0)),
};

// A port whose every call into the folder fails the given way, naming no path, or never answers.
const failing = (how: string, folder: string): FolderPort => {
  const real = nodePort(home);
  const fail =
    <A>(call: (path: string) => Promise<A>) =>
    (path: string): Promise<A> => {
      if (!isAtOrUnder(path, folder)) return call(path);
      if (how === "hangs") return new Promise(() => {});
      return Promise.reject(Object.assign(new Error(`${how}: failed`), { code: how }));
    };
  return {
    table: async () => localTable(home),
    list: fail(real.list),
    stat: fail(real.stat),
    realPath: fail(real.realPath),
    readText: fail(real.readText),
  };
};

describe("F2: no Host operation fails, and what it notes names its path", () => {
  test("for every operation, every way a call fails, on a folder or below it", async () => {
    await holds(
      asyncProperty(
        record({
          operation: constantFrom(...Object.keys(OPERATIONS)),
          how: constantFrom("ETIMEDOUT", "EACCES", "EIO", "EPERM", "ENOENT", "hangs"),
          relative: constantFrom("Workspace", "Workspace/repo", "Workspace/repo/a.txt"),
        }),
        async ({ operation, how, relative }) => {
          const folder = at("Workspace");
          const places: PlacesApi = placesOver(failing(how, folder), localTable(home), {
            home,
            scans: [everywhere],
            limits: { ...CALL_LIMIT_MS, Local: 20 },
          });
          const host = hostOver(home, null, places);
          const path = at(relative);
          const run = OPERATIONS[operation] ?? assert.fail(operation);
          const exit = await Effect.runPromiseExit(run(host, path));
          assert.equal(exit._tag, "Success", `${operation} ${how} ${path}`);
          const notes = [
            ...(await Effect.runPromise(places.skipped)),
            ...(await Effect.runPromise(places.unread)),
          ];
          for (const note of notes) {
            assert.ok(isAtOrUnder(note.path, folder), `${note.path} is not where it failed`);
            assert.match(note.reason, how === "hangs" ? /ETIMEDOUT/u : new RegExp(how, "u"));
          }
          // A folder that is not there is nothing to note.
          if (how === "ENOENT") assert.deepEqual(notes, []);
          else assert.ok(notes.length <= 1, JSON.stringify(notes));
        },
      ),
      { numRuns: 120 },
    );
  });
});
