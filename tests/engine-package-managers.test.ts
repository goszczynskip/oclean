// The package managers driver over a made-up home: pnpm's store versions in
// every root (the one in use pruned, the others to the Trash, none without
// pnpm's answer); a cache whose tool is missing goes to the Trash only when it
// comes back by itself; uv offers prune and clean; ~/.cache folders are kept
// while a process of that name runs or when ps cannot tell; Playwright and
// Puppeteer keep the newest browser of each kind; Android's images no AVD
// uses go, and none when an AVD cannot be read; Maven is only reported.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { knownBytes } from "../src/engine/action.ts";
import { packageManagersDriver } from "../src/engine/drivers/packageManagers/driver.ts";
import {
  playwrightRevision,
  puppeteerVersion,
} from "../src/engine/drivers/packageManagers/browsers.ts";
import { avdImage } from "../src/engine/drivers/packageManagers/android.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { at } from "./support/constants.ts";
import {
  checkGuards,
  type Machine,
  argvOf,
  proposalsOf,
  surveyOf,
  trashed,
} from "./support/engineWorld.ts";
import { guardCoverage } from "./support/guardStops.ts";

const drivers = [packageManagersDriver];

const PNPM_WORLD: Machine = {
  drivers,
  host: {
    env: { XDG_DATA_HOME: at(".local/share") },
    answers: { "pnpm store path": `${at(".local/share/pnpm/store/v10")}\n` },
    folders: {
      [at(".local/share/pnpm/store")]: ["v10", "v3"],
      [at("Library/pnpm/store")]: ["v3"],
    },
  },
  sizes: { [at(".local/share/pnpm/store/v3")]: 40, [at("Library/pnpm/store/v3")]: 30 },
};

describe("pnpm", () => {
  const surveyed = surveyOf(PNPM_WORLD);

  test("the version pnpm uses is pruned, by pnpm, for an amount only it knows", async () => {
    const [prune] = proposalsOf(await surveyed, "CleanWithTool", "pnpm");
    assert.deepEqual(argvOf(prune), ["pnpm", "store", "prune"]);
    assert.deepEqual(prune?.targets, [at(".local/share/pnpm/store/v10")]);
    assert.deepEqual(prune?.frees, { _tag: "Unknown" });
  });

  test("every other version in every root goes to the Trash", async () => {
    const old = proposalsOf(await surveyed, "TrashOldStore").flatMap((one) => one.targets);
    assert.deepEqual(old.toSorted(), [
      at(".local/share/pnpm/store/v3"),
      at("Library/pnpm/store/v3"),
    ]);
  });

  test("without pnpm's answer no version is touched", async () => {
    const blind = await surveyOf({
      drivers,
      host: { folders: { [at("Library/pnpm/store")]: ["v3", "v10"] } },
    });
    assert.equal(proposalsOf(blind, "TrashOldStore").length, 0);
    assert.equal(proposalsOf(blind, "CleanWithTool", "pnpm").length, 0);
  });
});

const TOOLS_WORLD: Machine = {
  drivers,
  host: {
    answers: { "uv cache dir": `${at(".cache/uv")}\n` },
    folders: {
      [at(".npm/_cacache")]: ["index-v5", "content-v2"],
      [at(".cache/uv")]: ["wheels-v5"],
      [at("go/pkg/mod")]: ["cache"],
      [at(".m2/repository")]: ["org"],
    },
  },
  sizes: { [at(".cache/uv")]: 500, [at(".npm/_cacache")]: 70 },
};

describe("tools and their absence", () => {
  const surveyed = surveyOf(TOOLS_WORLD);

  test("uv offers both: prune (Low, unknown) and clean (Medium, all of it)", async () => {
    const [prune] = proposalsOf(await surveyed, "CleanWithTool", "uv");
    const [clean] = proposalsOf(await surveyed, "EmptyWithTool", "uv");
    assert.deepEqual(argvOf(prune), ["uv", "cache", "prune"]);
    assert.deepEqual(prune?.frees, { _tag: "Unknown" });
    assert.deepEqual(argvOf(clean), ["uv", "cache", "clean"]);
    assert.equal(clean?.risk, "Medium");
    assert.equal(clean && knownBytes(clean.frees), 500);
  });

  test("npm's cache goes to the Trash when npm is missing; it downloads again", async () => {
    const [npm] = proposalsOf(await surveyed, "TrashContents", "npm");
    assert.deepEqual(trashed(npm), [at(".npm/_cacache/content-v2"), at(".npm/_cacache/index-v5")]);
    assert.equal(npm && knownBytes(npm.frees), 70);
  });

  test("npm's folder around its cache (npx's packages) is npm's, measured, never removed", async () => {
    const found = await surveyed;
    const home = found.map.claims.get(at(".npm"));
    assert.equal(home?.owner.key, "npm");
    assert.equal(home?.facet, "Data");
    const targets = found.proposals.flatMap((one) => one.targets);
    assert.ok(!targets.includes(at(".npm")));
  });

  test("Go's module cache waits for go: its read-only files are go's to remove", async () => {
    const go = (await surveyed).proposals.filter((one) => one.owner.key === "go");
    assert.deepEqual(go, []);
  });

  test("Maven's repository is reported, never removed", async () => {
    const maven = (await surveyed).proposals.filter((one) => one.owner.key === "maven");
    assert.equal(maven.length, 1);
    assert.equal(maven[0]?.effect._tag, "ReportOnly");
  });
});

const cacheMachine = (ps?: string): Machine => ({
  drivers,
  host: {
    answers: ps === undefined ? {} : { "ps -axo comm=": ps },
    folders: {
      [at(".cache")]: ["opencode", "deno", "ruff", "huggingface", ".hidden"],
      [at(".cache/ruff")]: ["0.5"],
    },
  },
});

const cacheWorld = (ps?: string) => surveyOf(cacheMachine(ps));

describe("~/.cache", () => {
  test("a folder no rule names goes whole, unless its tool runs", async () => {
    const surveyed = await cacheWorld("/usr/bin/zsh\n/opt/opencode/opencode-cli\n");
    const folders = proposalsOf(surveyed, "TrashCacheFolder").flatMap((one) => one.targets);
    assert.deepEqual(folders, [at(".cache/deno")]);
    const kept = proposalsOf(surveyed, "Notice").find(
      (one) => one.targets[0] === at(".cache/opencode"),
    );
    assert.ok(kept?.why.includes("opencode-cli is running"));
  });

  test("a folder a rule names is the rule's; models are another driver's", async () => {
    const surveyed = await cacheWorld("zsh\n");
    assert.equal(surveyed.map.claims.get(at(".cache/ruff"))?.owner.key, "ruff");
    assert.equal(surveyed.map.claims.get(at(".cache/huggingface")), undefined);
    assert.equal(surveyed.map.claims.get(at(".cache/.hidden")), undefined);
  });

  test("when the process table cannot be read, every folder is only reported", async () => {
    const surveyed = await cacheWorld();
    assert.equal(proposalsOf(surveyed, "TrashCacheFolder").length, 0);
  });
});

const playwright = at("Library/Caches/ms-playwright");
const puppeteer = at(".cache/puppeteer");

const BROWSERS_WORLD: Machine = {
  drivers,
  host: {
    folders: {
      [playwright]: ["chromium-1155", "chromium-1248", "chromium-1234", "firefox-1509", "daemon"],
      [puppeteer]: ["chrome"],
      [`${puppeteer}/chrome`]: ["mac_arm-157.0.8103.78", "mac_arm-131.0.6778.204"],
    },
  },
};

describe("browsers of test tools", () => {
  const surveyed = surveyOf(BROWSERS_WORLD);

  test("all but the newest revision of each browser go", async () => {
    const old = proposalsOf(await surveyed, "TrashOldBrowser").flatMap((one) => one.targets);
    assert.deepEqual(old.toSorted(), [
      `${puppeteer}/chrome/mac_arm-131.0.6778.204`,
      `${playwright}/chromium-1155`,
      `${playwright}/chromium-1234`,
    ]);
  });

  test("a revision is read from its folder name, and a stray folder is none", () => {
    assert.equal(
      playwrightRevision(AbsolutePath.make(`${playwright}/chromium_headless_shell-1248`))?.group,
      "chromium_headless_shell",
    );
    assert.equal(playwrightRevision(AbsolutePath.make(`${playwright}/daemon`)), null);
    assert.equal(
      puppeteerVersion(AbsolutePath.make(`${puppeteer}/chrome/mac_arm-157.0.1`))?.group,
      "chrome mac_arm",
    );
  });
});

const sdk = at("Library/Android/sdk");
const images = `${sdk}/system-images`;
const avd = at(".android/avd");
const androidMachine = (config?: string): Machine => ({
  drivers,
  host: {
    texts: config === undefined ? {} : { [`${avd}/Pixel.avd/config.ini`]: config },
    folders: {
      [sdk]: ["system-images"],
      [images]: ["android-34", "android-30"],
      [`${images}/android-34`]: ["google_apis"],
      [`${images}/android-34/google_apis`]: ["arm64-v8a"],
      [`${images}/android-30`]: ["google_apis"],
      [`${images}/android-30/google_apis`]: ["arm64-v8a"],
      [avd]: ["Pixel.avd"],
      [`${avd}/Pixel.avd`]: ["config.ini"],
    },
  },
});
const USED_IMAGE = "hw.ram=2048\nimage.sysdir.1=system-images/android-34/google_apis/arm64-v8a/\n";

const androidWorld = (config?: string) => surveyOf(androidMachine(config));

describe("Android SDK", () => {
  test("an image no AVD uses goes; the one an AVD names stays", async () => {
    const surveyed = await androidWorld(
      "hw.ram=2048\nimage.sysdir.1=system-images/android-34/google_apis/arm64-v8a/\n",
    );
    const removed = proposalsOf(surveyed, "RemoveSystemImage").flatMap((one) => one.targets);
    assert.deepEqual(removed, [`${images}/android-30/google_apis/arm64-v8a`]);
  });

  test("when an AVD's config cannot be read, no image is proposed", async () => {
    assert.equal(proposalsOf(await androidWorld(), "RemoveSystemImage").length, 0);
  });

  test("the image an AVD uses is read from its config", () => {
    assert.equal(
      avdImage("image.sysdir.1=system-images/android-34/google_apis/arm64-v8a/"),
      "system-images/android-34/google_apis/arm64-v8a",
    );
    assert.equal(avdImage("hw.ram=1"), null);
  });
});

describe("law GD1: every guard the driver plans stops its step", () => {
  const coverage = guardCoverage(packageManagersDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    await checkGuards(coverage, PNPM_WORLD);
    await checkGuards(coverage, TOOLS_WORLD);
    await checkGuards(coverage, BROWSERS_WORLD);
    await checkGuards(coverage, cacheMachine("/usr/bin/zsh\n/opt/opencode/opencode-cli\n"));
    await checkGuards(coverage, androidMachine(USED_IMAGE));
    // The tools' own caches: Dart's pub (dart there), CocoaPods' (pod missing), Cargo's sources.
    await checkGuards(coverage, {
      drivers,
      host: {
        answers: { "dart --version": "3.5" },
        folders: {
          [at(".pub-cache")]: ["hosted"],
          [at("Library/Caches/CocoaPods")]: ["Pods"],
          [at(".cargo/registry/src")]: ["index.crates.io"],
        },
      },
      sizes: {
        [at(".pub-cache")]: 50,
        [at("Library/Caches/CocoaPods")]: 40,
        [at(".cargo/registry/src")]: 30,
      },
    });
  });
});
