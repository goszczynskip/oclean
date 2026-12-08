// The Homebrew driver: brew's dry run decoded item by item (binary units,
// broken links, warnings ignored) from a real `brew cleanup -n`; cleanup and
// prune-all as alternatives sized by brew itself; autoremove and several
// versions only reported; guards against a running brew; verify stops when
// brew would now remove something the owner did not see.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { knownBytes } from "../src/engine/action.ts";
import { homebrewDriver } from "../src/engine/drivers/homebrew/driver.ts";
import {
  autoremoveNames,
  cleanupItems,
  totalBytes,
} from "../src/engine/drivers/homebrew/output.ts";
import { at, HOME } from "./support/constants.ts";
import { probes } from "./support/engine.ts";
import {
  checkGuards,
  findIdle,
  machine,
  proposalsOf,
  surveyOf,
  trashed,
} from "./support/engineWorld.ts";
import { guardCoverage } from "./support/guardStops.ts";
import { fixture } from "./support/fixtures.ts";

const cleanupN = fixture("homebrew", "cleanup-n.txt");
const pruneAllN = fixture("homebrew", "cleanup-prune-all-n.txt");
const MB = 1024 ** 2;

describe("brew cleanup -n", () => {
  const items = cleanupItems(cleanupN);

  test("every Would remove line is an item; warnings and the summary are not", () => {
    const lines = cleanupN.split("\n").filter((line) => line.startsWith("Would remove"));
    assert.equal(items.length, lines.length);
    assert.ok(!items.some((item) => item.path.includes("Skipping")));
  });

  test("sizes are binary units and add up to brew's own total", () => {
    const sqlite = items.find((item) => item.path === "/opt/homebrew/Cellar/sqlite/3.50.4");
    assert.equal(sqlite?.bytes, Math.round(5.1 * MB));
    // "This operation would free approximately 566.2MB": each line is rounded.
    assert.ok(Math.abs(totalBytes(items) - 566.2 * MB) < 0.5 * MB);
  });

  test("a broken link is an item that frees nothing", () => {
    const link = items.find((item) => item.path === "/opt/homebrew/bin/code");
    assert.equal(link?.bytes, 0);
  });

  test("prune=all frees more than a plain cleanup", () => {
    assert.ok(totalBytes(cleanupItems(pruneAllN)) > totalBytes(items));
  });

  test("autoremove lists the formulae after its header, and nothing without one", () => {
    const said = "==> Would autoremove 2 unneeded formulae:\nlibfoo\nlibbar\n";
    assert.deepEqual(autoremoveNames(said), ["libfoo", "libbar"]);
    assert.deepEqual(autoremoveNames(""), []);
  });
});

const prefix = "/opt/homebrew";
const cache = at("Library/Caches/Homebrew");

const answers = (dryRun: string) => ({
  "brew --prefix": `${prefix}\n`,
  "brew --cache": `${cache}\n`,
  "brew cleanup -n": dryRun,
  "brew cleanup --prune=all -n": pruneAllN,
  "brew autoremove -n": "==> Would autoremove 1 unneeded formula:\nlibfoo\n",
});

const host = (dryRun: string) => ({
  answers: answers(dryRun),
  folders: {
    [prefix]: ["Cellar", "var"],
    [`${prefix}/Cellar`]: ["sqlite", "zstd"],
    [`${prefix}/Cellar/sqlite`]: ["3.50.4", "3.54.1"],
    [`${prefix}/Cellar/zstd`]: ["1.6.0"],
    [cache]: ["downloads", "api"],
    [`${cache}/downloads`]: [
      "abc--zstd-1.6.0.bottle.tar.gz",
      "def--bitwarden-cli-1.0.bottle.tar.gz",
    ],
  },
});

const world = { drivers: [homebrewDriver], host: host(cleanupN) };

describe("the Homebrew driver", () => {
  const surveyed = surveyOf(world);

  test("brew cleanup frees what its dry run says, over the prefix and the cache", async () => {
    const [cleanup] = proposalsOf(await surveyed, "BrewCleanup");
    assert.deepEqual(cleanup?.effect, {
      _tag: "ToolCommand",
      argv: ["brew", "cleanup"],
      cwd: null,
    });
    assert.deepEqual(cleanup?.targets, [prefix, cache]);
    assert.equal(cleanup && knownBytes(cleanup.frees), totalBytes(cleanupItems(cleanupN)));
  });

  test("prune=all is offered as well because it frees more", async () => {
    const [all] = proposalsOf(await surveyed, "BrewPruneAll");
    assert.equal(all && knownBytes(all.frees), totalBytes(cleanupItems(pruneAllN)));
  });

  test("nothing runs while brew runs or holds its locks", async () => {
    const [cleanup] = proposalsOf(await surveyed, "BrewCleanup");
    const tags = cleanup?.guards.map((guard) => guard._tag);
    assert.ok(tags?.includes("ProcessNotRunning"));
    assert.ok(
      cleanup?.guards.some(
        (guard) =>
          guard._tag === "NoOpenHandles" && guard.paths[0] === `${prefix}/var/homebrew/locks`,
      ),
    );
  });

  test("autoremove and several versions are reported, never run", async () => {
    const notices = proposalsOf(await surveyed, "Notice");
    assert.ok(notices.every((one) => one.effect._tag === "ReportOnly"));
    assert.ok(notices.some((one) => one.why.includes("libfoo")));
    assert.ok(notices.some((one) => one.why.includes("sqlite")));
    assert.ok(!notices.some((one) => one.why.includes("zstd")));
  });

  test("the downloads folder is the rule's alternative: its contents to the Trash", async () => {
    const [downloads] = proposalsOf(await surveyed, "TrashContents");
    assert.deepEqual(downloads?.targets, [`${cache}/downloads`]);
  });

  test("a protected-looking download is left out, not the reason to refuse the rest", async () => {
    const [downloads] = proposalsOf(await surveyed, "TrashContents");
    assert.deepEqual(trashed(downloads), [`${cache}/downloads/abc--zstd-1.6.0.bottle.tar.gz`]);
    assert.equal((await surveyed).refused.length, 0);
  });

  test("without brew the driver is missing, and says how to get it", async () => {
    const availability = await Effect.runPromise(
      homebrewDriver.availability.pipe(
        Effect.provide(machine({ drivers: [homebrewDriver], host: {} })),
      ),
    );
    assert.equal(availability._tag, "Missing");
  });
});

const verifyWith = async (dryRun: string) => {
  const surveyed = await surveyOf(world);
  const [cleanup] = proposalsOf(surveyed, "BrewCleanup");
  assert.ok(cleanup);
  const layer = Layer.merge(machine({ drivers: [homebrewDriver], host: host(dryRun) }), probes());
  return Effect.runPromise(
    homebrewDriver
      .verify(cleanup, { map: surveyed.map, home: HOME, running: [], attended: true })
      .pipe(Effect.provide(layer)),
  );
};

describe("verify", () => {
  test("the same dry run goes ahead", async () => {
    assert.deepEqual(await verifyWith(cleanupN), { _tag: "Go" });
  });

  test("a dry run that would remove more stops, naming what is new", async () => {
    const more = `${cleanupN}Would remove: /opt/homebrew/Cellar/node/20.0.0 (10 files, 50MB)\n`;
    const verdict = await verifyWith(more);
    assert.equal(verdict._tag, "Stop");
    assert.ok(
      verdict._tag === "Stop" && verdict.reasons.some((one) => one.includes("node/20.0.0")),
    );
  });
});

describe("law GD1: every guard the driver plans stops its step", () => {
  const coverage = guardCoverage(homebrewDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    await checkGuards(coverage, world);
    // A service's log left alone for a week (an item rule).
    const logs = `${prefix}/var/log`;
    const base = host(cleanupN);
    await checkGuards(coverage, {
      drivers: [homebrewDriver],
      host: {
        answers: { ...base.answers, [findIdle(logs, 7 * 1440)]: `${logs}/old.log\n` },
        folders: { ...base.folders, [`${prefix}/var`]: ["log"], [logs]: ["old.log"] },
      },
    });
  });
});
