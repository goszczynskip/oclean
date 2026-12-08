// The idle thresholds of the cloud and downloads drivers and the downloads
// switch: a config without them means their defaults (90, 7, 30 days; the
// downloads driver off), a bad value is refused, a change shows in the diff a
// waiting run gives, and the downloads driver runs only when its own key
// turns it on.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Schema } from "effect";
import { resolveConfig } from "../src/domain/config.ts";
import { ConfigFile } from "../src/domain/configFile.ts";
import { configDiff, formatConfigChange } from "../src/domain/configDiff.ts";
import { switchedOn } from "../src/engine/switches.ts";
import { configFile } from "./support/world.ts";
import { HOME } from "./support/constants.ts";

const decode = Schema.decodeUnknownSync(ConfigFile);

describe("idle thresholds", () => {
  test("a config without them means 90 days for cloud files, 7 for installers, 30 for downloads", () => {
    const config = resolveConfig(decode(JSON.parse(JSON.stringify(configFile))), HOME);
    assert.deepEqual(
      [config.cloud.idleDays, config.downloads.installerDays, config.downloads.idleDays],
      [90, 7, 30],
    );
  });

  test("a day count outside 1–3650 is refused", () => {
    assert.throws(() => decode({ ...configFile, cloud: { idle_days: 0 } }));
    assert.throws(() => decode({ ...configFile, downloads: { idle_days: 4000 } }));
    assert.throws(() => decode({ ...configFile, downloads: { installer_days: 1.5 } }));
  });

  test("a change shows in the diff; writing the default does not", () => {
    assert.deepEqual(configDiff(configFile, { ...configFile, cloud: { idle_days: 90 } }), []);
    const changes = configDiff(configFile, {
      ...configFile,
      cloud: { idle_days: 30 },
      downloads: { idle_days: 60 },
    });
    assert.deepEqual(
      changes.map((change) => formatConfigChange(change)),
      ["cloud.idle_days: 90 -> 30", "downloads.idle_days: 30 -> 60"],
    );
  });
});

const sourcesOf = (file: ConfigFile) => resolveConfig(file, HOME).sources;

describe("the downloads switch", () => {
  test("off by default, even with every category switch on", () => {
    const all = { caches: true, packages: true, models: true, docker: true };
    assert.equal(switchedOn(sourcesOf(configFile), "downloads", "TrashIdleDownload"), false);
    assert.equal(
      switchedOn(sourcesOf({ ...configFile, sources: all }), "downloads", "TrashUsedInstaller"),
      false,
    );
  });

  test("its own key turns it on, and the diff says so", () => {
    const on = { ...configFile, sources: { downloads: true } };
    assert.equal(switchedOn(sourcesOf(on), "downloads", "TrashIdleDownload"), true);
    assert.equal(switchedOn(sourcesOf(configFile), "downloads", "TrashUsedInstaller"), false);
    assert.deepEqual(
      configDiff(configFile, on).map((change) => formatConfigChange(change)),
      ["sources.downloads: false -> true"],
    );
  });
});
