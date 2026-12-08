// The engine's rules over proposals, whoever proposed them: leftovers by how
// complete the inventory is and how long they sat idle; what alternatives
// free together (the larger, once); the two modes of an item (a Deeper action
// names the Default it replaces, never riskier-looking than it, never ticked
// in advance, never chosen together with it); report-only notices are not
// refused for the paths they name; and an unsized path is never a complete 0.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { AbsolutePath, Bytes, EpochSeconds } from "../src/domain/primitives.ts";
import { type ActionProposal, actionId } from "../src/engine/action.ts";
import { refusal } from "../src/engine/refusal.ts";
import type { Claim } from "../src/engine/claim.ts";
import { ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { asLeftover, leftoverStanding, RECENT_LEFTOVER } from "../src/engine/leftovers.ts";
import { exclusiveChoice, preselectOf, withModes } from "../src/engine/modes.ts";
import { ownTallies, resolveOwnership } from "../src/engine/ownership.ts";
import { alternatives, reclaimable } from "../src/engine/reclaim.ts";
import { at, HOME, NOW } from "./support/constants.ts";
import { localPlaces } from "../src/system/Places.ts";

const DAY = 86_400;

const slack = {
  driver: DriverId.make("appFootprint"),
  key: OwnerKey.make("com.tinyspeck.slackmacgap"),
  label: "Slack",
};

const proposal = (
  kind: string,
  targets: ReadonlyArray<string>,
  bytes: number,
  extra: Partial<ActionProposal> = {},
): ActionProposal => {
  const paths = targets.map((one) => at(one)) as unknown as readonly [
    AbsolutePath,
    ...Array<AbsolutePath>,
  ];
  return {
    id: actionId(slack, ActionKind.make(kind), paths[0]),
    owner: slack,
    kind: ActionKind.make(kind),
    targets: paths,
    effect: { _tag: "Trash", paths },
    risk: "Low",
    regenerates: "Rebuilt",
    frees: { _tag: "Known", bytes: Bytes.make(bytes) },
    facts: {},
    guards: [],
    consent: "Required",
    why: kind,
    ...extra,
  };
};

const caches = proposal("ClearCaches", ["Library/Caches/com.tinyspeck.slackmacgap"], 3_000);
const uninstall = proposal(
  "Uninstall",
  ["Library/Caches/com.tinyspeck.slackmacgap", "Library/Application Support/Slack"],
  9_000,
  { mode: "Deeper", alternativeOf: caches.id, risk: "High", regenerates: "Lost" },
);

describe("leftovers", () => {
  test("idle 30 days from a complete inventory: offered as proposed", () => {
    assert.equal(leftoverStanding(true, EpochSeconds.make(NOW - 31 * DAY), NOW), "Idle");
    const offered = asLeftover(caches, true, EpochSeconds.make(NOW - 31 * DAY), NOW);
    assert.deepEqual(offered, caches);
  });

  test("more recent: offered too, but unticked, riskier and labelled", () => {
    const recent = asLeftover(caches, true, EpochSeconds.make(NOW - 2 * DAY), NOW);
    assert.equal(recent.preselect, false);
    assert.equal(recent.risk, "High");
    assert.ok(recent.why.startsWith(RECENT_LEFTOVER));
    assert.equal(recent.effect._tag, "Trash");
    assert.equal(preselectOf(recent), false);
  });

  test("from an incomplete inventory, or when its age cannot be told: report only", () => {
    for (const [complete, last] of [
      [false, EpochSeconds.make(NOW - 90 * DAY)],
      [true, null],
    ] as const) {
      const shown = asLeftover(caches, complete, last, NOW);
      assert.equal(shown.effect._tag, "ReportOnly");
      assert.deepEqual(shown.frees, { _tag: "Unknown" });
    }
  });
});

describe("what alternatives free together", () => {
  test("clearing caches and uninstalling count the larger once, never the sum", () => {
    const other = {
      ...caches,
      owner: { ...slack, key: OwnerKey.make("other") },
      id: actionId(
        { ...slack, key: OwnerKey.make("other") },
        ActionKind.make("ClearCaches"),
        at("x"),
      ),
      targets: [at("x")] as const,
      effect: { _tag: "Trash", paths: [at("x")] } as const,
    };
    assert.equal(reclaimable([caches, uninstall]), 9_000);
    assert.equal(reclaimable([caches, uninstall, other]), 12_000);
    assert.equal(alternatives([caches, uninstall, other]).length, 2);
  });

  test("a Deeper action and its Default are alternatives even on other targets", () => {
    const vm = proposal("DeleteVm", ["vm"], 50_000, { mode: "Deeper", alternativeOf: caches.id });
    assert.equal(reclaimable([caches, vm]), 50_000);
  });
});

describe("two modes", () => {
  test("a Deeper action stands beside its Default, unticked, never less risky", () => {
    const softer = { ...uninstall, risk: "Low" as const, preselect: true };
    const { proposals, refused } = withModes([{ ...caches, risk: "Medium" }, softer]);
    assert.deepEqual(refused, []);
    const deeper = proposals.find((one) => one.mode === "Deeper");
    assert.equal(deeper?.risk, "Medium");
    assert.equal(deeper?.preselect, false);
    assert.ok(deeper !== undefined && !preselectOf(deeper));
  });

  test("a Deeper action without its Default, or of another owner, is refused", () => {
    const alone = withModes([uninstall]);
    assert.match(alone.refused[0]?.reason ?? "", /is not offered/);
    const nameless = withModes([caches, { ...uninstall, alternativeOf: null }]);
    assert.match(nameless.refused[0]?.reason ?? "", /must name the Default/);
    const stranger = { ...uninstall, owner: { ...slack, key: OwnerKey.make("zoom") } };
    assert.match(withModes([caches, stranger]).refused[0]?.reason ?? "", /another owner/);
    const pointing = withModes([{ ...caches, alternativeOf: caches.id }]);
    assert.match(pointing.refused[0]?.reason ?? "", /only a Deeper action/);
  });

  test("ticked in advance by default only when low risk and it comes back, or a chore", () => {
    assert.equal(preselectOf(caches), true);
    assert.equal(preselectOf({ ...caches, regenerates: "Lost" }), false);
    assert.equal(preselectOf({ ...caches, risk: "Medium" }), false);
    assert.equal(preselectOf({ ...caches, risk: "High", consent: "Automatic" }), true);
    assert.equal(preselectOf({ ...caches, preselect: false }), false);
  });

  test("the owner may choose one of two alternatives, never both", () => {
    const chosen = [
      { item: 1, proposal: caches },
      { item: 2, proposal: uninstall },
    ];
    assert.deepEqual(exclusiveChoice(chosen), [[1, 2]]);
    assert.deepEqual(exclusiveChoice([chosen[0]!]), []);
  });
});

const claim = (path: AbsolutePath): Claim => ({
  path,
  owner: { driver: DriverId.make("appleData"), key: OwnerKey.make("vm"), label: "Swap" },
  strength: "Exact",
  evidence: [{ _tag: "Fallback" }],
  facet: null,
  boundary: null,
});

describe("refusal", () => {
  test("a report-only notice on a protected path is shown; acting on it is refused", () => {
    const vm = AbsolutePath.make("/private/var/vm");
    const map = resolveOwnership([claim(vm)], []);
    const owner = claim(vm).owner;
    const base = {
      ...caches,
      owner,
      id: actionId(owner, ActionKind.make("Notice"), vm),
      targets: [vm] as const,
    };
    const notice: ActionProposal = {
      ...base,
      effect: { _tag: "ReportOnly", hint: "swap", open: null },
    };
    assert.equal(
      refusal(notice, map, { home: HOME, running: [] }, localPlaces(HOME).mediumOf),
      null,
    );
    const trash: ActionProposal = { ...base, effect: { _tag: "Trash", paths: [vm] } };
    assert.match(
      refusal(trash, map, { home: HOME, running: [] }, localPlaces(HOME).mediumOf) ?? "",
      /inside \/private/,
    );
    const stranger = { ...notice, owner: slack };
    assert.match(
      refusal(stranger, map, { home: HOME, running: [] }, localPlaces(HOME).mediumOf) ?? "",
      /not owned by Slack/,
    );
  });
});

describe("tallies", () => {
  test("a path nobody sized is not a complete zero", () => {
    const path = at("Library/Caches/x");
    const map = resolveOwnership(
      [
        {
          path,
          owner: slack,
          strength: "Exact",
          evidence: [{ _tag: "Fallback" }],
          facet: null,
          boundary: null,
        },
      ],
      [],
    );
    const own = ownTallies(map, new Map([[path, { _tag: "NotSized" }]]));
    assert.deepEqual(own.get(path), { bytes: 0, complete: false, unreadable: [] });
  });
});
