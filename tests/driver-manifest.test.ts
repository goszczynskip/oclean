// The drivers' manifest and the drivers agree: the registry runs exactly the
// manifest's drivers in its claim order, each driver says of itself what its
// entry says, and what the manifest says of a driver's kinds (the removals
// its stops take, the kinds with a switch of their own) names kinds the
// driver proposes. A stored step's category and label, read from the
// manifest without loading a driver, are then the driver's own. Each driver
// reads only the config.json section its entry names.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";
import { Effect } from "effect";
import { driverSwitches, isDriverSwitch } from "../src/domain/driverSwitches.ts";
import { driverLabelOf, engineCategories, stepCategoryOfDriver } from "../src/engine/categories.ts";
import type { Driver } from "../src/engine/driver.ts";
import {
  claimOrder,
  driverEntry,
  type SectionKey,
  sectionOf,
  sections,
  stopRulesOf,
} from "../src/engine/drivers/manifest.ts";
import { Drivers } from "../src/engine/registry.ts";

const registered = (platform: "darwin" | "linux"): ReadonlyArray<Driver> =>
  Effect.runSync(
    Effect.map(Drivers, (drivers) => drivers.all).pipe(
      Effect.provide(Drivers.forPlatform(platform)),
    ),
  );

const darwin = registered("darwin");

const kindsOf = (driver: Driver): ReadonlyArray<string> => [...driver.actions.keys()];

describe("the registry and the manifest", () => {
  test("macOS runs every driver of the manifest, in its claim order: cloud first, the residual last", () => {
    assert.deepEqual(
      darwin.map((driver) => driver.id),
      claimOrder,
    );
    assert.equal(claimOrder[0], "cloud");
    assert.equal(claimOrder.at(-1), "residual");
  });

  test("another platform keeps the order, without the drivers that are not for it", () => {
    const linux: ReadonlyArray<string> = registered("linux").map((driver) => driver.id);
    assert.deepEqual(
      linux,
      claimOrder.filter((id) => linux.includes(id)),
    );
    assert.ok(!linux.includes("xcode"));
  });

  test("each driver says of itself what its entry says", () => {
    for (const driver of darwin) {
      const entry = driverEntry(driver.id);
      assert.ok(entry !== undefined, driver.id);
      assert.equal(driver.label, entry.label, driver.id);
      assert.equal(driver.category, entry.category, driver.id);
    }
  });

  test("a stored step shows in its driver's category, an archive's in Archives", () => {
    for (const driver of darwin) {
      const expected = driver.id === "archives" ? "Archives" : driver.category;
      assert.equal(stepCategoryOfDriver(driver.id), expected, driver.id);
      assert.equal(driverLabelOf(driver.id), driver.label);
    }
  });

  test("a driver the manifest does not know shows as Unknown, by its id", () => {
    assert.equal(stepCategoryOfDriver("older"), "Unknown");
    assert.equal(driverLabelOf("older"), "older");
    assert.equal(driverEntry("toString"), undefined);
  });

  test("every measurement shows each driver's category but Downloads, and System", () => {
    const shown = new Set(darwin.map((driver) => driver.category));
    shown.delete("Downloads");
    shown.add("System");
    assert.deepEqual([...engineCategories].toSorted(), [...shown].toSorted());
  });
});

describe("what the manifest says of a driver's kinds", () => {
  test("a removal its stops take is a kind the driver proposes", () => {
    for (const driver of darwin) {
      const removals = Object.keys(stopRulesOf(driver.id).removals ?? {});
      for (const kind of removals)
        assert.ok(kindsOf(driver).includes(kind), `${driver.id}/${kind}`);
    }
  });

  test("a kind with a switch of its own is a kind the driver proposes", () => {
    for (const driver of darwin) {
      const kinds = Object.keys(driverEntry(driver.id)?.kindSwitches ?? {});
      for (const kind of kinds) assert.ok(kindsOf(driver).includes(kind), `${driver.id}/${kind}`);
    }
  });
});

describe("the drivers' own switches", () => {
  test("every driver has one but the residual, which only reports", () => {
    const switchable = darwin.map((driver) => driver.id).filter((id) => id !== "residual");
    assert.deepEqual(new Set(driverSwitches), new Set(switchable));
    assert.equal(isDriverSwitch("residual"), false);
  });
});

// A driver reads only the config.json section its entry names (owner decision 2026-12-05): in its
// folder, every `config.<section>` (or `config?.<section>`), and every section taken apart from a
// config, is its own. The shared folder is no driver's and reads none.
const DRIVERS_DIR = join(import.meta.dirname, "../src/engine/drivers");
const SECTION = new RegExp(`\\bconfig\\??\\.(${Object.keys(sections).join("|")})\\b`, "g");
const TAKEN_APART = /\{([^{}]*)\}\s*=\s*(?:yield\*\s*)?[\w.?]*\bconfig\b/g;

const isSection = (name: string): name is SectionKey => Object.hasOwn(sections, name);

// Each section a driver's file reads that is not the driver's own, as `<file>: config.<section>`.
const foreignReads = (driver: string, file: string, text: string): ReadonlyArray<string> => {
  const own = sectionOf(driver);
  const read = [
    ...[...text.matchAll(SECTION)].map((match) => match[1] ?? ""),
    ...[...text.matchAll(TAKEN_APART)].flatMap((match) =>
      (match[1] ?? "").split(",").map((part) => part.split(":")[0]?.trim() ?? ""),
    ),
  ];
  return [...new Set(read.filter((name) => isSection(name) && name !== own))].map(
    (name) => `${file}: config.${name}`,
  );
};

const driverFiles = () =>
  readdirSync(DRIVERS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((dir) =>
      readdirSync(join(DRIVERS_DIR, dir.name), { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".ts"))
        .map((name) => ({ driver: dir.name, file: `${dir.name}/${name}` })),
    );

describe("config.json sections", () => {
  test("every section is some driver's, and a driver names only a section the manifest has", () => {
    const named = new Set(claimOrder.flatMap((id) => sectionOf(id) ?? []));
    assert.deepEqual([...named].toSorted(), Object.keys(sections).toSorted());
  });

  test("a driver reads only its own section", () => {
    const found = driverFiles().flatMap(({ driver, file }) =>
      foreignReads(driver, file, readFileSync(join(DRIVERS_DIR, file), "utf8")),
    );
    assert.deepEqual(found, []);
  });

  test("a read of another driver's section is found, written either way", () => {
    assert.deepEqual(foreignReads("cloud", "cloud/x.ts", "context.config?.cloud.idleDays"), []);
    assert.deepEqual(foreignReads("cloud", "cloud/x.ts", "context.config?.docker.unusedDays"), [
      "cloud/x.ts: config.docker",
    ]);
    assert.deepEqual(foreignReads("shared", "shared/x.ts", "const { repos } = context.config;"), [
      "shared/x.ts: config.repos",
    ]);
    assert.deepEqual(
      foreignReads("archives", "archives/x.ts", "const { repos: r, apps } = yield* env.config"),
      ["archives/x.ts: config.apps"],
    );
  });
});
