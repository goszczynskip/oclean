// The developer-stack drivers' rule data decodes, cites Mole, names only its
// own driver, and keeps ids unique; and the registry lists the drivers where
// the design puts them: docker and xcode right after cloud, runtimes and
// models after package managers, all before apps and the residual.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Schema } from "effect";
import { Drivers } from "../src/engine/registry.ts";
import { PathRule } from "../src/engine/rule.ts";
import { dockerRules } from "../src/engine/rules/docker.ts";
import { modelsRules } from "../src/engine/rules/models.ts";
import { runtimesRules } from "../src/engine/rules/runtimes.ts";
import { xcodeRules } from "../src/engine/rules/xcode.ts";

const idsOf = (rules: ReadonlyArray<PathRule>) => rules.map((rule) => rule.id);

const byDriver = {
  xcode: xcodeRules,
  docker: dockerRules,
  runtimes: runtimesRules,
  models: modelsRules,
};

const codec = Schema.Array(PathRule);

const checkRules = (driver: string, rules: ReadonlyArray<PathRule>) => {
  assert.deepEqual(Schema.decodeSync(codec)(Schema.encodeSync(codec)(rules)), rules);
  assert.ok(rules.every((rule) => rule.source.startsWith("mole:")));
  assert.ok(rules.every((rule) => rule.owner._tag === "Tool" && rule.owner.driver === driver));
};

describe("rule data", () => {
  for (const [driver, rules] of Object.entries(byDriver)) {
    test(`${driver}: round-trips, cites Mole, and names only ${driver}`, () => {
      checkRules(driver, rules);
    });
  }

  test("ids are unique across the four", () => {
    const ids = Object.values(byDriver).flatMap((rules) => idsOf(rules));
    assert.equal(new Set(ids).size, ids.length);
  });
});

describe("registry", () => {
  test("precedence: the design's registry order", async () => {
    const read = Effect.gen(function* () {
      return (yield* Drivers).all;
    });
    const all = await Effect.runPromise(read.pipe(Effect.provide(Drivers.forPlatform("darwin"))));
    assert.deepEqual(
      all.map((driver) => driver.id),
      [
        "cloud",
        "docker",
        "xcode",
        "homebrew",
        "appleData",
        "repos",
        "archives",
        "packageManagers",
        "runtimes",
        "models",
        "devToolData",
        "appFootprint",
        "downloads",
        "residual",
      ],
    );
  });
});
