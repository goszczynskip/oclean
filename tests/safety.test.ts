// Safe or Destructive (src/domain/safety.ts): one definition, derived from
// what a driver says of an action, never stored. Only a Safe action is ticked
// in advance or runs on its own; a Destructive one, or one offered but not
// due, always waits for the owner (engine/modes.ts).
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { safetyClassOf } from "../src/domain/safety.ts";
import type { ActionProposal } from "../src/engine/action.ts";
import { ActionId, ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { preselectOf, withModes } from "../src/engine/modes.ts";
import { safetyOf } from "../src/engine/action.ts";
import { pathRules } from "../src/engine/rules/pathRules.ts";
import { appleDataItems } from "../src/engine/rules/appleData.ts";
import { homebrewItems } from "../src/engine/rules/homebrew.ts";
import { AbsolutePath, Bytes } from "../src/domain/primitives.ts";

describe("the class of an action", () => {
  const cases: ReadonlyArray<readonly [string, string, string, string]> = [
    ["Low", "Rebuilt", "ToolCommand", "Safe"],
    ["Low", "Redownloaded", "ToolCommand", "Safe"],
    ["Low", "Unknown", "ToolCommand", "Safe"],
    // Something regenerable moved to the Trash or evicted to the cloud.
    ["Low", "Redownloaded", "Trash", "Safe"],
    ["Low", "Redownloaded", "Evict", "Safe"],
    ["Medium", "Unknown", "Trash", "Safe"],
    // Lost wins: an emptied Trash takes it for good (the owner's idle
    // download, Ollama's data, a repository with no copy anywhere).
    ["High", "Lost", "Trash", "Destructive"],
    ["Low", "Lost", "Evict", "Destructive"],
    // Removed for good with nothing to bring it back.
    ["Medium", "Lost", "ToolCommand", "Destructive"],
    // Beyond this disk, whatever comes back here.
    ["External", "Redownloaded", "ToolCommand", "Destructive"],
    ["External", "Unknown", "Trash", "Destructive"],
    // A notice runs nothing.
    ["External", "Lost", "ReportOnly", "Safe"],
  ];
  for (const [risk, regenerates, effect, expected] of cases) {
    test(`${risk} · ${regenerates} · ${effect}: ${expected}`, () => {
      assert.equal(safetyClassOf({ risk, regenerates, effect }), expected);
    });
  }
});

const remoteFacts = (state?: string) => ({
  remote: "origin",
  branch: "feature",
  head: "a".repeat(40),
  pr: {
    number: 7,
    url: "https://github.com/o/r/pull/7",
    ...(state === undefined ? {} : { state }),
  },
});

describe("a remote branch whose pull request was merged", () => {
  const remote = { risk: "External", regenerates: "Lost", effect: "ToolCommand" } as const;
  test("is Safe: its content is in the default branch and the code host can restore it", () => {
    assert.equal(safetyClassOf({ ...remote, facts: remoteFacts("Merged") }), "Safe");
  });

  test("without a merged pull request stays Destructive", () => {
    for (const facts of [
      remoteFacts("Open"),
      remoteFacts("Closed"),
      remoteFacts(),
      { ...remoteFacts(), pr: null },
      null,
      undefined,
    ]) {
      assert.equal(safetyClassOf({ ...remote, facts }), "Destructive", JSON.stringify(facts));
    }
  });

  test("a merged pull request does not save what else is Lost here", () => {
    const facts = { pr: { number: 7, url: "u", state: "Merged" } };
    assert.equal(
      safetyClassOf({ risk: "Medium", regenerates: "Lost", effect: "ToolCommand", facts }),
      "Destructive",
    );
  });
});

describe("logs and other rules that lose nothing the owner needs", () => {
  const rules = [...pathRules, ...appleDataItems, ...homebrewItems("/opt/homebrew")];
  test("every log rule says Rebuilt: Safe, and ticked in advance when its risk is low", () => {
    const logs = rules.filter((rule) => rule.kind === "Logs");
    assert.ok(logs.length >= 5);
    for (const rule of logs) {
      assert.equal(rule.regenerates, "Rebuilt", rule.id);
      const trashed = proposal({
        effect: { _tag: "Trash", paths: [AbsolutePath.make("/l")] },
        risk: rule.risk,
        regenerates: rule.regenerates,
        consent: "Required",
      });
      assert.equal(safetyOf(trashed), "Safe", rule.id);
      if (rule.risk === "Low") assert.equal(preselectOf(trashed), true, rule.id);
    }
  });

  test("only Xcode's archives stay Lost among the rules (a report: your builds for distribution)", () => {
    assert.deepEqual(
      rules.filter((rule) => rule.regenerates === "Lost").map((rule) => rule.id),
      ["xcode-archives"],
    );
  });
});

const proposal = (fields: Partial<ActionProposal>): ActionProposal => ({
  id: ActionId.make("repos/app/X"),
  owner: { driver: DriverId.make("repos"), key: OwnerKey.make("app"), label: "app" },
  kind: ActionKind.make("X"),
  targets: [AbsolutePath.make("/w")],
  effect: { _tag: "ToolCommand", argv: ["true"], cwd: null },
  risk: "Low",
  regenerates: "Rebuilt",
  frees: { _tag: "Known", bytes: Bytes.make(1) },
  facts: {},
  guards: [],
  consent: "Automatic",
  why: "",
  ...fields,
});

describe("only the owner starts what loses something or is not due", () => {
  test("a Safe chore is ticked in advance and runs on its own", () => {
    const [made] = withModes([proposal({})]).proposals;
    assert.equal(made?.consent, "Automatic");
    assert.equal(preselectOf(made ?? assert.fail()), true);
  });

  test("a Destructive action waits for consent and is never ticked, whatever its driver said", () => {
    const given = proposal({ regenerates: "Lost", preselect: true });
    assert.equal(preselectOf(given), false);
    const [made] = withModes([given]).proposals;
    assert.equal(made?.consent, "Required");
    assert.equal(made?.preselect, false);
  });

  test("an action offered but not due waits for consent and is never ticked", () => {
    const given = proposal({ due: false });
    assert.equal(preselectOf(given), false);
    assert.equal(withModes([given]).proposals[0]?.consent, "Required");
  });
});
