// The driver engine's ownership map: one owner per path, the deepest claim
// owning its subtree, ties broken by registry order and reported, boundaries
// that keep other drivers out, and bytes counted once with unreadable sizes
// never read as zero. Plus the engine's refusal of actions that reach beyond
// their owner.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { ActionProposal } from "../src/engine/action.ts";
import { refusal } from "../src/engine/refusal.ts";
import type { Claim, Strength } from "../src/engine/claim.ts";
import { ActionId, ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { ownerOf, ownerTallies, ownTallies, resolveOwnership } from "../src/engine/ownership.ts";
import type { Sized } from "../src/engine/walker.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { at, HOME, measured } from "./support/constants.ts";
import { localPlaces } from "../src/system/Places.ts";

// `who` is "<driver>/<owner key>".
const claim = (
  who: string,
  path: AbsolutePath,
  strength: Strength = "Exact",
  boundary: Claim["boundary"] = null,
): Claim => {
  const [driver = "", key = ""] = who.split("/");
  return {
    path,
    owner: { driver: DriverId.make(driver), key: OwnerKey.make(key), label: key },
    strength,
    evidence: [{ _tag: "Fallback" }],
    facet: null,
    boundary,
  };
};

const order = ["cloud", "packageManagers", "appFootprint", "residual"].map((id) =>
  DriverId.make(id),
);

describe("resolveOwnership", () => {
  test("the deepest claim owns its subtree; the outer one keeps the rest", () => {
    const map = resolveOwnership(
      [
        claim("residual/unclaimed", HOME, "Fallback"),
        claim(
          "appFootprint/com.tinyspeck.slackmacgap",
          at("Library/Caches/com.tinyspeck.slackmacgap"),
        ),
      ],
      order,
    );
    assert.equal(
      ownerOf(map, at("Library/Caches/com.tinyspeck.slackmacgap/Cache/data_1"))?.owner.key,
      "com.tinyspeck.slackmacgap",
    );
    assert.equal(ownerOf(map, at("Documents/report.pdf"))?.owner.key, "unclaimed");
    assert.equal(ownerOf(map, AbsolutePath.make("/opt/homebrew")), null);
  });

  test("on one path the stronger claim wins, whatever the driver order", () => {
    const path = at("Library/Caches/pip");
    const map = resolveOwnership(
      [
        claim("appFootprint/pip-name", path, "Heuristic"),
        claim("packageManagers/pip", path, "Exact"),
      ],
      order,
    );
    assert.equal(map.claims.get(path)?.owner.key, "pip");
    assert.deepEqual(map.conflicts, []);
  });

  test("equal strength on one path: nobody owns it until the owner decides", () => {
    const path = at("Library/Caches/Homebrew");
    const map = resolveOwnership(
      [
        claim("residual/unclaimed", HOME, "Fallback"),
        claim("appFootprint/brew-app", path),
        claim("packageManagers/brew", path),
      ],
      order,
    );
    assert.equal(map.claims.has(path), false);
    // Its bytes stay with the enclosing claim, the residual.
    assert.equal(ownerOf(map, path)?.owner.key, "unclaimed");
    assert.equal(map.conflicts.length, 1);
    assert.equal(map.conflicts[0]?.decided, null);
    assert.deepEqual(
      map.conflicts[0]?.candidates.map((one) => one.owner.driver),
      ["packageManagers", "appFootprint"],
    );
  });

  test("the owner's decision gives a contested path to the driver they chose", () => {
    const path = at("Library/Caches/Homebrew");
    const claims = [claim("appFootprint/brew-app", path), claim("packageManagers/brew", path)];
    const map = resolveOwnership(claims, order, new Map([[path, DriverId.make("appFootprint")]]));
    assert.equal(map.claims.get(path)?.owner.key, "brew-app");
    assert.equal(map.conflicts[0]?.decided, "appFootprint");
  });

  test("a decision naming no candidate leaves the path undecided", () => {
    const path = at("Library/Caches/Homebrew");
    const claims = [claim("appFootprint/brew-app", path), claim("packageManagers/brew", path)];
    const map = resolveOwnership(claims, order, new Map([[path, DriverId.make("cloud")]]));
    assert.equal(map.claims.has(path), false);
    assert.equal(map.conflicts[0]?.decided, null);
  });

  test("two claims of the same owner on one path are no conflict", () => {
    const path = at("Library/Caches/pip");
    const map = resolveOwnership(
      [claim("packageManagers/pip", path), claim("packageManagers/pip", path)],
      order,
    );
    assert.equal(map.claims.get(path)?.owner.key, "pip");
    assert.deepEqual(map.conflicts, []);
  });

  test("nobody else may claim inside a Sealed claim; its own driver may", () => {
    const drive = at("Library/CloudStorage/OneDrive-Acme");
    const map = resolveOwnership(
      [
        claim("cloud/oneDrive", drive, "Exact", "Sealed"),
        claim("cloud/oneDrive", AbsolutePath.make(`${drive}/Shared`)),
        claim("packageManagers/npm", AbsolutePath.make(`${drive}/project/.npm/_cacache`)),
      ],
      order,
    );
    assert.ok(!map.claims.has(AbsolutePath.make(`${drive}/project/.npm/_cacache`)));
    assert.equal(
      ownerOf(map, AbsolutePath.make(`${drive}/project/.npm/_cacache`))?.owner.key,
      "oneDrive",
    );
    assert.ok(map.claims.has(AbsolutePath.make(`${drive}/Shared`)));
  });

  test("nothing is claimed inside an Exclude claim, not even by its own driver", () => {
    const mount = at("Library/Developer/CoreDevice/DeviceFS");
    const map = resolveOwnership(
      [
        claim("residual/elsewhere", mount, "Exact", "Exclude"),
        claim("residual/elsewhere", AbsolutePath.make(`${mount}/x`)),
      ],
      order,
    );
    assert.ok(!map.claims.has(AbsolutePath.make(`${mount}/x`)));
    assert.equal(ownerOf(map, AbsolutePath.make(`${mount}/x`))?.path, mount);
  });
});

describe("tallies", () => {
  const caches = at("Library/Caches");
  const slack = at("Library/Caches/com.tinyspeck.slackmacgap");
  const map = resolveOwnership(
    [
      claim("residual/unclaimed", HOME, "Fallback"),
      claim("appFootprint/slack", slack),
      claim("appFootprint/slack", at("Applications/Slack.app")),
    ],
    order,
  );

  test("each byte is counted once: the outer claim loses what nested claims own", () => {
    const own = ownTallies(
      map,
      new Map([
        [HOME, measured(1000)],
        [slack, measured(300)],
        [at("Applications/Slack.app"), measured(200)],
      ]),
    );
    assert.equal(own.get(HOME)?.bytes, 500);
    assert.equal(ownerTallies(map, own).get("appFootprint/slack")?.bytes, 500);
    assert.equal(ownerTallies(map, own).get("residual/unclaimed")?.bytes, 500);
    assert.ok(!own.has(caches));
  });

  test("an unreadable claim is listed as unreadable and makes its owner's total incomplete", () => {
    const own = ownTallies(
      map,
      new Map<AbsolutePath, Sized>([
        [HOME, measured(1000)],
        [slack, { _tag: "Unreadable", reason: "EPERM" }],
      ]),
    );
    const slackTotal = ownerTallies(map, own).get("appFootprint/slack");
    assert.equal(slackTotal?.complete, false);
    assert.ok(slackTotal?.unreadable.includes(slack));
  });
});

const trash = (driver: string, key: string, path: AbsolutePath): ActionProposal => ({
  id: ActionId.make(`${driver}/${key}/${path}`),
  owner: { driver: DriverId.make(driver), key: OwnerKey.make(key), label: key },
  kind: ActionKind.make("Test"),
  targets: [path],
  effect: { _tag: "Trash", paths: [path] },
  risk: "Low",
  regenerates: "Rebuilt",
  frees: { _tag: "Unknown" },
  facts: null,
  guards: [],
  consent: "Required",
  why: "test",
});

describe("refusal", () => {
  const drive = at("Library/CloudStorage/OneDrive-Acme");
  const cache = at("Library/Caches/com.tinyspeck.slackmacgap");
  const map = resolveOwnership(
    [
      claim("residual/unclaimed", HOME, "Fallback"),
      claim("cloud/oneDrive", drive, "Exact", "Sealed"),
      claim("appFootprint/slack", cache),
    ],
    order,
  );

  test("an owner may trash what it owns", () => {
    assert.equal(
      refusal(
        trash("appFootprint", "slack", cache),
        map,
        { home: HOME, running: [] },
        localPlaces(HOME).mediumOf,
      ),
      null,
    );
  });

  test("no driver may trash inside a cloud folder", () => {
    const why = refusal(
      trash("residual", "unclaimed", AbsolutePath.make(`${drive}/big.mov`)),
      map,
      { home: HOME, running: [] },
      localPlaces(HOME).mediumOf,
    );
    assert.match(why ?? "", /cloud folder/);
  });

  test("nothing may trash a folder holding another owner's claim", () => {
    const why = refusal(
      trash("residual", "unclaimed", at("Library")),
      map,
      { home: HOME, running: [] },
      localPlaces(HOME).mediumOf,
    );
    assert.match(why ?? "", /holds/);
  });

  test("nothing may trash the home folder or a critical root, even its owner", () => {
    assert.notEqual(
      refusal(
        trash("residual", "unclaimed", HOME),
        map,
        { home: HOME, running: [] },
        localPlaces(HOME).mediumOf,
      ),
      null,
    );
  });
});
