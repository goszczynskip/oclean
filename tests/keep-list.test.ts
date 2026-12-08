// One "always keep" list per driver (owner decision 2026-12-05): ignoring an owner puts its entry in
// its driver's section `keep` (an app by bundle id, a repository by path with ~, a Docker engine by
// key); the global `ignore` is gone, refused with where each entry goes. A kept owner is measured,
// its removal never planned; the panel reads how it is kept (engine/kept.ts).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "vitest";
import { Effect, Layer, Result } from "effect";
import { expand, loadConfig } from "../src/domain/config.ts";
import { ignoreRefusal, withoutIgnore } from "../src/domain/configFile.ts";
import { configDiff, formatConfigChange } from "../src/domain/configDiff.ts";
import {
  itemKeyOf,
  keepEntries,
  keepEntryOf,
  listsEntry,
  withKeepEntry,
} from "../src/domain/keepList.ts";
import { AbsolutePath, BundleId, EpochSeconds } from "../src/domain/primitives.ts";
import type { HoldRecord } from "../src/domain/records.ts";
import { keptByRunning, keptOwner } from "../src/engine/kept.ts";
import type { Stop } from "../src/engine/stops.ts";
import { ConfigFiles } from "../src/system/ConfigFiles.ts";
import { Place } from "../src/system/Place.ts";
import { configFile, FIGMA } from "./support/world.ts";
import { HOME } from "./support/constants.ts";

const at = expand(HOME);
const home = AbsolutePath.make(HOME);

describe("a driver's keep list", () => {
  test("an item key names its entry: an app by bundle id, a repository by path with ~, docker by key", () => {
    assert.deepEqual(keepEntryOf("appFootprint/com.figma.Desktop", HOME), {
      section: "apps",
      driver: "appFootprint",
      value: "com.figma.Desktop",
    });
    assert.deepEqual(keepEntryOf(`repos/${HOME}/Workspace/app`, HOME), {
      section: "repos",
      driver: "repos",
      value: "~/Workspace/app",
    });
    assert.deepEqual(keepEntryOf("docker/colima:default", HOME), {
      section: "docker",
      driver: "docker",
      value: "colima:default",
    });
  });

  test("an owner no keep list can name has no entry", () => {
    assert.equal(keepEntryOf("homebrew/cache", HOME), null);
    assert.equal(keepEntryOf("appFootprint/leftover:x y", HOME), null);
    assert.equal(keepEntryOf("com.figma.Desktop", HOME), null);
  });

  test("each entry stands for the item key it came from", () => {
    for (const key of [
      "appFootprint/com.figma.Desktop",
      `repos/${HOME}/Workspace/app`,
      "docker/desktop",
    ]) {
      const entry = keepEntryOf(key, HOME);
      assert.ok(entry !== null);
      assert.equal(itemKeyOf(entry, at), key);
    }
  });

  test("an entry is listed once; ~/x and its absolute path are one; taken out, it is gone", () => {
    const entry = { section: "repos", driver: "repos", value: "~/Workspace/app" } as const;
    const once = withKeepEntry(configFile, entry, true, at);
    const twice = withKeepEntry(once, { ...entry, value: `${HOME}/Workspace/app` }, true, at);
    assert.deepEqual(twice.repos.keep, ["~/Workspace/precious", `${HOME}/Workspace/app`]);
    assert.ok(listsEntry(twice, entry, at));
    const gone = withKeepEntry(twice, entry, false, at);
    assert.deepEqual(gone.repos.keep, ["~/Workspace/precious"]);
    assert.deepEqual(
      keepEntries(gone).map((one) => `${one.section}:${one.value}`),
      ["repos:~/Workspace/precious", `apps:${FIGMA}`],
    );
  });

  test("docker's list is made when the file has no docker section", () => {
    const entry = { section: "docker", driver: "docker", value: "desktop" } as const;
    assert.deepEqual(withKeepEntry(configFile, entry, true, at).docker, { keep: ["desktop"] });
  });

  test("a change shows in a waiting run's diff", () => {
    const entry = { section: "docker", driver: "docker", value: "desktop" } as const;
    assert.deepEqual(
      configDiff(configFile, withKeepEntry(configFile, entry, true, at)).map((change) =>
        formatConfigChange(change),
      ),
      ["docker.keep: +desktop"],
    );
  });

  test("written through the config file, it loads again and keeps the rest of the file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mac-cleanup-keep-"));
    try {
      const path = join(dir, "config.json");
      writeFileSync(path, JSON.stringify(configFile));
      const entry = keepEntryOf("appFootprint/com.tinyspeck.slackmacgap", HOME);
      assert.ok(entry !== null);
      const program = Effect.gen(function* () {
        const files = yield* ConfigFiles;
        yield* files.write(path, withKeepEntry(yield* files.read(path), entry, true, at));
        return yield* files.read(path);
      });
      const read = await Effect.runPromise(
        Effect.provide(program, ConfigFiles.Live.pipe(Layer.provide(Place.layer))),
      );
      assert.deepEqual(read.apps.keep, [FIGMA, "com.tinyspeck.slackmacgap"]);
      assert.deepEqual(read.repos, configFile.repos);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the global ignore of before", () => {
  const old = {
    ...configFile,
    ignore: {
      apps: ["com.tinyspeck.slackmacgap", FIGMA],
      repos: ["~/Workspace/old"],
      owners: ["docker/desktop", "homebrew/x"],
    },
  };

  test("is refused, naming where each entry goes", () => {
    const refusal = ignoreRefusal(old);
    assert.ok(refusal !== null);
    assert.match(refusal, /apps\.keep/);
    assert.match(refusal, /docker\/desktop → docker\.keep "desktop"/);
    assert.match(refusal, /homebrew\/x \(its driver keeps nothing/);
    const loaded = loadConfig(old, home);
    assert.ok(Result.isFailure(loaded));
    assert.equal(loaded.failure, refusal);
  });

  test("converted, each entry is in its driver's keep list once; what no list holds is said", () => {
    const { file, dropped } = withoutIgnore(old);
    assert.deepEqual(dropped, ["homebrew/x"]);
    const loaded = loadConfig(file, home);
    assert.ok(Result.isSuccess(loaded));
    assert.deepEqual(loaded.success.file.apps.keep, [FIGMA, "com.tinyspeck.slackmacgap"]);
    assert.deepEqual(loaded.success.file.repos.keep, ["~/Workspace/precious", "~/Workspace/old"]);
    assert.deepEqual(loaded.success.file.docker?.keep, ["desktop"]);
  });

  test("a file without it is left as it is", () => {
    assert.equal(ignoreRefusal(configFile), null);
    assert.deepEqual(withoutIgnore(configFile), { file: configFile, dropped: [] });
  });
});

// An owner's stop: usable, or withheld with why.
const stop = (blocked: string | null): Stop => ({
  id: blocked === null ? "Safe" : "Whole",
  label: blocked === null ? "Safe" : "Remove repo",
  actions: [],
  whole: blocked !== null,
  wholeAction: null,
  destructive: false,
  frees: 0 as Stop["frees"],
  freesComplete: true,
  blocked,
});

describe("how an owner is kept", () => {
  const appHold: HoldRecord = {
    _tag: "App",
    bundleId: BundleId.make("com.spotify.client"),
    label: null,
    path: null,
    origin: "Gui",
    createdAt: EpochSeconds.make(1),
    until: null,
  };
  const file = {
    ...configFile,
    repos: { ...configFile.repos, keep: ["~/Workspace/precious", "~/Workspace/client-*"] },
    docker: { keep: ["desktop"] },
  };
  const kept = keptOwner(file, home, [appHold]);

  test("by its keep list's own entry: listed, so un-ignoring stops it", () => {
    assert.deepEqual(kept(`appFootprint/${FIGMA}`), {
      by: "Config",
      reason: "kept by apps.keep in config.json",
      listed: true,
    });
    assert.deepEqual(kept("docker/desktop"), {
      by: "Config",
      reason: "kept by docker.keep in config.json",
      listed: true,
    });
  });

  test("by a glob of repos.keep: kept, not listed", () => {
    assert.deepEqual(kept(`repos/${HOME}/Workspace/client-a`), {
      by: "Config",
      reason: "kept by repos.keep in config.json",
      listed: false,
    });
  });

  test("by a hold", () => {
    assert.deepEqual(kept("appFootprint/com.spotify.client"), {
      by: "Hold",
      reason: "kept (hold)",
      listed: false,
    });
  });

  test("not at all, or by a driver that keeps nothing", () => {
    assert.equal(kept(`repos/${HOME}/Workspace/other`), null);
    assert.equal(kept("homebrew/cache"), null);
  });

  const running = `${HOME}/Workspace/mac-cleanup is part of the running cleanup`;

  test("every way withheld because it is what runs: kept, by running", () => {
    assert.deepEqual(keptByRunning([stop(running)]), {
      by: "Running",
      reason: running,
      listed: false,
    });
  });

  test("a way left, or withheld for another reason (macOS's own): not kept", () => {
    assert.equal(keptByRunning([stop(null), stop(running)]), null);
    assert.equal(keptByRunning([stop("part of macOS")]), null);
    assert.equal(keptByRunning([]), null);
  });
});
