// Path rules: the ported data decodes and cites its source, matching expands
// ~ and keeps * within one segment, the most specific rule wins, and a rule
// turns into guards and a proposal as its template says.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Schema } from "effect";
import { AbsolutePath, Bytes } from "../src/domain/primitives.ts";
import type { Claim } from "../src/engine/claim.ts";
import { DriverId, OwnerKey, RuleId } from "../src/engine/ids.ts";
import { guardsFor, PathRule, ruleFor, rulesOf } from "../src/engine/rule.ts";
import { proposeFromRule } from "../src/engine/ruleActions.ts";
import { pathRules } from "../src/engine/rules/pathRules.ts";
import { at, HOME, NOW } from "./support/constants.ts";

const byId = (id: string) => {
  const found = pathRules.find((rule) => rule.id === id);
  assert.ok(found, id);
  return found;
};

describe("pathRules data", () => {
  test("every rule round-trips through its schema and has a unique id", () => {
    const decode = Schema.decodeUnknownSync(Schema.Array(PathRule));
    assert.deepEqual(decode(Schema.encodeSync(Schema.Array(PathRule))(pathRules)), pathRules);
    assert.equal(new Set(pathRules.map((rule) => rule.id)).size, pathRules.length);
  });
});

describe("ruleFor", () => {
  test("~ is the home folder", () => {
    assert.equal(ruleFor(at(".npm/_cacache"), pathRules, HOME)?.id, "npm-cache");
    assert.equal(ruleFor(AbsolutePath.make("/Users/other/.npm/_cacache"), pathRules, HOME), null);
  });

  test("a glob segment matches one level only", () => {
    assert.equal(ruleFor(at("Library/pnpm/store/v10"), pathRules, HOME)?.id, "pnpm-store");
    assert.equal(ruleFor(at("Library/pnpm/store/v10/files"), pathRules, HOME), null);
  });

  test("a rule names its folder, not what is inside it", () => {
    assert.equal(ruleFor(at("Library/Logs"), pathRules, HOME)?.id, "user-logs");
    assert.equal(ruleFor(at("Library/Logs/Slack"), pathRules, HOME), null);
  });

  test("of two matching rules the one with the longer literal part wins", () => {
    const broad: PathRule = {
      ...byId("user-logs"),
      id: RuleId.make("any-cache"),
      pattern: "~/Library/Caches/*",
    };
    const rules = [broad, ...pathRules];
    assert.equal(ruleFor(at("Library/Caches/pip"), rules, HOME)?.id, "pip-cache");
    assert.equal(ruleFor(at("Library/Caches/other"), rules, HOME)?.id, "any-cache");
  });

  test("a driver reads only the rules naming it", () => {
    const ids = new Set<string>(
      rulesOf(pathRules, DriverId.make("packageManagers")).map((rule) => rule.id),
    );
    assert.ok(ids.has("npm-cache"));
    assert.ok(!ids.has("chrome-cache"));
  });
});

describe("guardsFor", () => {
  test("every rule guards against protected paths; a tool command needs the tool", () => {
    const tags = guardsFor(byId("npm-cache"), at(".npm/_cacache"), NOW).map((guard) => guard._tag);
    assert.deepEqual(tags, ["NotProtected", "ToolAvailable", "ProcessNotRunning"]);
  });

  test("an idle threshold becomes NotModifiedSince that many days before planning", () => {
    const idle = guardsFor(byId("user-logs"), at("Library/Logs"), NOW).find(
      (guard) => guard._tag === "NotModifiedSince",
    );
    assert.equal(idle?._tag === "NotModifiedSince" ? idle.since : null, NOW - 7 * 86_400);
  });

  test("an app's rule waits for the app to quit", () => {
    const guard = guardsFor(byId("chrome-cache"), at("Library/Caches/Google/Chrome"), NOW)[1];
    assert.equal(
      guard?._tag === "ProcessNotRunning" ? guard.bundleIds[0] : null,
      "com.google.Chrome",
    );
  });
});

const claimOf = (path: AbsolutePath, key: string): Claim => ({
  path,
  owner: { driver: DriverId.make("packageManagers"), key: OwnerKey.make(key), label: key },
  strength: "Exact" as const,
  evidence: [{ _tag: "Fallback" as const }],
  facet: "Cache",
  boundary: null,
});

describe("proposeFromRule", () => {
  const own = { bytes: 5_000, complete: true, unreadable: [] };

  test("a tool that empties its cache frees all of it; one that prunes frees an unknown amount", () => {
    const npm = proposeFromRule({
      rule: byId("npm-cache"),
      claim: claimOf(at(".npm/_cacache"), "npm"),
      own,
      contents: [],
      now: NOW,
    });
    assert.deepEqual(npm?.frees, { _tag: "Known", bytes: Bytes.make(5_000) });
    assert.deepEqual(npm?.effect, {
      _tag: "ToolCommand",
      argv: ["npm", "cache", "clean", "--force"],
      cwd: null,
    });
    const uv = proposeFromRule({
      rule: byId("uv-cache"),
      claim: claimOf(at(".cache/uv"), "uv"),
      own,
      contents: [],
      now: NOW,
    });
    assert.deepEqual(uv?.frees, { _tag: "Unknown" });
  });

  test("trashing contents names each entry, and nothing is proposed for an empty folder", () => {
    const folder = at("Library/Developer/Xcode/DerivedData");
    const entries = [
      AbsolutePath.make(`${folder}/App-abc`),
      AbsolutePath.make(`${folder}/Lib-def`),
    ];
    const rule = byId("xcode-derived-data");
    const proposal = proposeFromRule({
      rule,
      claim: claimOf(folder, "derivedData"),
      own,
      contents: entries,
      now: NOW,
    });
    assert.deepEqual(proposal?.effect, { _tag: "Trash", paths: entries });
    assert.equal(
      proposeFromRule({ rule, claim: claimOf(folder, "derivedData"), own, contents: [], now: NOW }),
      null,
    );
  });
});
