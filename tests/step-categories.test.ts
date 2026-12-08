// A driver's step belongs to its driver's category and waits for consent when
// it is an action.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { categoryOf, needsConsent } from "../src/domain/step.ts";
import { ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";

// A driver's step of `driver`.
const step = (driver: string) =>
  ({
    _tag: "DriverAction",
    driver: DriverId.make(driver),
    kind: ActionKind.make("ClearCaches"),
    owner: { driver: DriverId.make(driver), key: OwnerKey.make("x"), label: "X" },
    targets: [AbsolutePath.make("/Users/test/x")],
    effect: { _tag: "Trash", paths: [AbsolutePath.make("/Users/test/x")] },
    risk: "Low",
    regenerates: "Rebuilt",
    frees: { _tag: "Unknown" },
    guards: [],
    facts: null,
    why: "",
  }) as const;

describe("categories", () => {
  test("a driver's action waits for consent, its chore does not", () => {
    assert.equal(needsConsent(step("repos")), true);
    assert.equal(needsConsent({ ...step("repos"), _tag: "DriverChore" }), false);
  });

  test("a driver's step is in its driver's category; an unknown driver's is Unknown", () => {
    assert.equal(categoryOf(step("appFootprint")), "Apps");
    assert.equal(categoryOf(step("packageManagers")), "Packages");
    assert.equal(categoryOf(step("someNewDriver")), "Unknown");
  });
});
