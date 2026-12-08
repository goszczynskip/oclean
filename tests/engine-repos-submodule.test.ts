// A repository with a git submodule, on disk, through the repos driver: the
// submodule's git directory (`.git/modules/<name>`) is the parent's .git and
// never a repository of its own; the submodule's working tree is a nested
// repository that goes with its parent: the idle parent is archived and
// trashed with it, its removal naming it (owner report 2026-12-05, law N1; the
// old planner left the parent alone); the submodule is never archived or
// trashed alone (its history is in the parent's .git); nothing is refused.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { Effect, Layer } from "effect";
import { AbsolutePath, EpochSeconds } from "../src/domain/primitives.ts";
import { AppInventory } from "../src/engine/drivers/appFootprint/inventory.ts";
import { archivesDriver } from "../src/engine/drivers/archives/driver.ts";
import { reposDriver } from "../src/engine/drivers/repos/driver.ts";
import { ReposEnv } from "../src/engine/drivers/repos/env.ts";
import { SUBMODULE } from "../src/engine/drivers/repos/idle.ts";
import { survey } from "../src/engine/engine.ts";
import { Host } from "../src/engine/host.ts";
import { ownerOf } from "../src/engine/ownership.ts";
import { Drivers } from "../src/engine/registry.ts";
import { Walker } from "../src/engine/walker.ts";
import { PullRequests } from "../src/strategy/PullRequests.ts";
import { Archiver } from "../src/system/Archiver.ts";
import { Branches } from "../src/system/Branches.ts";
import { ConfigFiles } from "../src/system/ConfigFiles.ts";
import { Disk } from "../src/system/Disk.ts";
import { Git } from "../src/system/Git.ts";
import { Place } from "../src/system/Place.ts";
import { Settings } from "../src/system/Settings.ts";
import { Store } from "../src/store/Store.ts";
import { configFile } from "./support/world.ts";
import { noEvictor } from "./support/engine.ts";
import { makeRepo, sh } from "./support/git.ts";
import { Places } from "../src/system/Places.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "mac-cleanup-submodule-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const old = new Date("2020-01-01T00:00:00Z");

// ~/Workspace/app with ~/Workspace/app/lib, a submodule of ~/lib-origin.
const workspace = join(root, "Workspace");
const origin = makeRepo(join(root, "lib-origin"));
const app = makeRepo(join(workspace, "app"));
sh(app, "submodule", "add", "-q", origin, "lib");
sh(app, "commit", "-q", "-m", "submodule");
const lib = AbsolutePath.make(join(app, "lib"));
for (const file of [
  join(app, "a.txt"),
  join(app, ".gitmodules"),
  join(lib, "a.txt"),
  join(lib, ".git"),
  lib,
]) {
  utimesSync(file, old, old);
}

const configPath = join(root, "config.json");
writeFileSync(
  configPath,
  JSON.stringify({
    ...configFile,
    repos: {
      ...configFile.repos,
      roots: [workspace],
      archive_roots: [workspace],
      archive_dir: join(root, "Archive"),
    },
  }),
);

const noHost = Layer.succeed(PullRequests, {
  id: "none",
  availability: Effect.succeed({ _tag: "Missing", hint: "no code host in this test" } as const),
  merged: () => Effect.succeed([]),
  states: () => Effect.succeed([]),
});

const surveyed = async () => {
  const home = process.env["HOME"];
  // The repos env reads the home folder (agents' worktree folders) from it.
  process.env["HOME"] = root;
  try {
    const services = Layer.mergeAll(
      Settings.layer(configPath).pipe(Layer.provide(ConfigFiles.Live), Layer.provide(Place.layer)),
      Place.layer,
      Store.layer(":memory:"),
      Disk.Live.pipe(Layer.provide(Places.local(AbsolutePath.make(root)))),
      Git.Live,
      Branches.Live,
      Archiver.Live,
      noHost,
    );
    const machine = Layer.mergeAll(
      Drivers.listed([reposDriver, archivesDriver]),
      Host.live,
      Walker.fixed(new Map()),
      AppInventory.fixed({ bundles: [], complete: true }),
      ReposEnv.layer.pipe(Layer.provide(services)),
      noEvictor,
    ).pipe(Layer.provideMerge(Places.local(AbsolutePath.make(root))));
    // Long after the last commit: both are idle past every threshold.
    const now = EpochSeconds.make(Math.floor(old.getTime() / 1000) + 400 * 86_400);
    return await Effect.runPromise(
      survey({ now, home: AbsolutePath.make(root), running: [], rules: [] }).pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test's entry point.
        Effect.provide(machine),
        Effect.scoped,
      ),
    );
  } finally {
    process.env["HOME"] = home;
  }
};

test("a submodule's git directory is its parent's .git; its working tree goes with its parent", async () => {
  const found = await surveyed();
  const modules = AbsolutePath.make(join(app, ".git", "modules", "lib"));
  assert.ok(
    ![...found.map.claims.keys()].some((path) => path.includes("/.git/modules/")),
    "nothing inside .git/modules is claimed on its own",
  );
  assert.equal(ownerOf(found.map, modules)?.owner.key, app);
  const projects = found.owned
    .filter((view) => view.owner.driver === "repos")
    .map((view) => view.owner.key)
    .toSorted();
  assert.deepEqual(projects, [app, lib]);
  const forApp = found.proposals.filter((one) => String(one.owner.key) === app);
  const trash = forApp.find((one) => one.kind === "TrashOriginal");
  assert.ok(forApp.some((one) => one.kind === "Archive"));
  assert.match(trash?.why ?? "", /With the repositories inside it: lib\./);
  assert.ok(!forApp.some((one) => one.kind === "RemovalWithheld"));
  // The submodule's working tree never goes alone: its history is in app's .git.
  const forLib = found.proposals.filter((one) => String(one.owner.key) === lib);
  assert.ok(!forLib.some((one) => one.kind === "Archive" || one.kind === "TrashOriginal"));
  assert.ok(
    forLib.some(
      (one) =>
        one.kind === "RemovalWithheld" && (one.facts as { reason?: string }).reason === SUBMODULE,
    ),
  );
  assert.deepEqual(
    found.refused.map((one) => one.reason),
    [],
  );
});
