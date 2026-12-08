// The ported rule data of the tool drivers and the helpers they share: every
// rule and item rule decodes, cites Mole, has a unique id and names its own
// driver; a pattern's globs list one level each and skip hidden names; the
// keep-newest policy compares versions by number and never lets go of one in
// use.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Schema } from "effect";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { ItemRule } from "../src/engine/drivers/shared/items.ts";
import { expandPattern } from "../src/engine/drivers/shared/probes.ts";
import { compareVersions, oldVersions } from "../src/engine/drivers/shared/versions.ts";
import { Host } from "../src/engine/host.ts";
import { PathRule } from "../src/engine/rule.ts";
import { appleDataItems, appleDataRules } from "../src/engine/rules/appleData.ts";
import { devToolDataItems, devToolDataRules } from "../src/engine/rules/devToolData.ts";
import { homebrewItems, homebrewRules } from "../src/engine/rules/homebrew.ts";
import { packageManagersRules } from "../src/engine/rules/packageManagers.ts";
import { pathRules } from "../src/engine/rules/pathRules.ts";
import { systemRules } from "../src/engine/rules/system.ts";
import { at, HOME } from "./support/constants.ts";

const byDriver = [
  ["packageManagers", packageManagersRules, []],
  ["devToolData", devToolDataRules, devToolDataItems],
  ["homebrew", homebrewRules, homebrewItems("/opt/homebrew")],
  ["appleData", [...appleDataRules, ...systemRules], appleDataItems],
] as const;

describe("the tool drivers' rule data", () => {
  test("every rule and item rule round-trips through its schema", () => {
    for (const [, rules, items] of byDriver) {
      const paths = Schema.Array(PathRule);
      const each = Schema.Array(ItemRule);
      assert.deepEqual(Schema.decodeSync(paths)(Schema.encodeSync(paths)(rules)), rules);
      assert.deepEqual(Schema.decodeSync(each)(Schema.encodeSync(each)(items)), items);
    }
  });

  test("ids are unique across every rule and item rule", () => {
    const items = byDriver.flatMap(([, , list]) => [...list]).map((rule) => rule.id);
    const ids = [...pathRules.map((rule) => rule.id), ...items];
    assert.equal(new Set(ids).size, ids.length);
  });

  test("each file's rules name its own driver", () => {
    for (const [driver, rules, items] of byDriver) {
      for (const rule of [...rules, ...items]) {
        assert.ok(rule.owner._tag === "Tool" && rule.owner.driver === driver, rule.id);
      }
    }
  });

  test("the shared catalog holds every tool rule once", () => {
    const ids = new Set(pathRules.map((rule) => rule.id));
    for (const [, rules] of byDriver) {
      for (const rule of rules) assert.ok(ids.has(rule.id), rule.id);
    }
  });
});

describe("expandPattern", () => {
  const layer = Host.fixed({
    home: HOME,
    folders: {
      [at(".gem/ruby")]: ["3.3.0", "3.2.0", ".DS_Store"],
      [at(".gem/ruby/3.3.0")]: ["cache"],
      [at(".gem/ruby/3.2.0")]: ["gems"],
    },
  });
  const expand = (pattern: string) =>
    Effect.runPromise(expandPattern(pattern, HOME).pipe(Effect.provide(layer)));

  test("a glob segment lists one level; a literal tail must exist", async () => {
    assert.deepEqual(await expand("~/.gem/ruby/*/cache"), [at(".gem/ruby/3.3.0/cache")]);
  });

  test("hidden names do not match a glob", async () => {
    assert.deepEqual((await expand("~/.gem/ruby/*")).toSorted(), [
      at(".gem/ruby/3.2.0"),
      at(".gem/ruby/3.3.0"),
    ]);
  });

  test("a glob segment that spells the dot lists hidden names", async () => {
    assert.deepEqual(await expand("~/.gem/ruby/.*"), [at(".gem/ruby/.DS_Store")]);
  });

  test("a literal path that is not there is nothing", async () => {
    assert.deepEqual(await expand("~/.cargo/registry/cache"), []);
  });
});

const of = (group: string, version: string) => ({
  group,
  version,
  path: AbsolutePath.make(`/x/${group}-${version}`),
});

describe("versions", () => {
  test("compared part by part, by number", () => {
    assert.ok(compareVersions("2.1.9", "2.1.10") < 0);
    assert.ok(compareVersions("v2.15.0", "2.9.0") > 0);
    assert.ok(compareVersions("1.0.0-beta", "1.0.0") < 0);
    assert.equal(compareVersions("3.3", "3.3"), 0);
  });

  test("all but the newest of each group are old, never one in use", () => {
    const all = [of("a", "1"), of("a", "3"), of("a", "2"), of("b", "1")];
    assert.deepEqual(
      oldVersions(all, 1).map((one) => one.path),
      ["/x/a-2", "/x/a-1"],
    );
    assert.deepEqual(
      oldVersions(all, 1, new Set(["/x/a-1"])).map((one) => one.path),
      ["/x/a-2"],
    );
  });
});
