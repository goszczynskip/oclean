// Laws D1, D2 (owner report 2026-12-05: after run 1 the panel still showed what it had removed).
// D1: after a run, no Done step's target is shown with its old size: the measurement read back
// (its items and its categories) no longer offers what was done, and counts its bytes out.
// D2: an owner removed whole is no longer shown, and a node removed whole goes with what is
// under it; nothing else of the measurement changes.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { AbsolutePath, Bytes, MeasureSnapshotId, EpochSeconds } from "../src/domain/primitives.ts";
import type { StoredItems } from "../src/domain/measureItem.ts";
import { measureItem } from "../src/domain/measureItem.ts";
import { settledItems } from "../src/domain/settled.ts";
import { applyFromMeasure } from "../src/workflows/fromMeasure.ts";
import { latestItems, latestMeasure, measure } from "../src/workflows/measure.ts";
import { fakeDriver } from "./support/drivers.ts";
import { HOME, measured } from "./support/constants.ts";
import { makeWorld } from "./support/world.ts";

const TOOL = AbsolutePath.make(`${HOME}/Library/Caches/tool`);
const OTHER = AbsolutePath.make(`${HOME}/Library/Caches/other`);
const clear = (key: string, path: string) => `devToolData/${key}/ClearCache/${path}`;

describe("law D1: after a run, what it took is not shown with its old size", () => {
  test("the cleared cache's action and bytes are gone from the measurement read back", async () => {
    const env = await makeWorld();
    env.world.file = { ...env.world.file, sources: { caches: true } };
    env.world.engine.drivers = [
      fakeDriver("devToolData", [
        { path: TOOL, key: "tool" },
        { path: OTHER, key: "other" },
      ]),
    ];
    env.world.engine.sizes.set(TOOL, measured(5_000));
    env.world.engine.sizes.set(OTHER, measured(7_000));
    env.world.engine.host = { home: HOME, trashed: [] };
    const view = await env.run(measure);
    const before = view.categories.find((one) => one.category === "DevTools");
    await env.run(
      applyFromMeasure({
        snapshot: MeasureSnapshotId.make(view.snapshot),
        select: [clear("tool", TOOL)],
        confirmDestructive: [],
        discardChanges: false,
        hold: false,
      }),
    );
    const items = await env.run(latestItems("DevTools"));
    const tool = items?.items.find((item) => item.key === "devToolData/tool");
    const other = items?.items.find((item) => item.key === "devToolData/other");
    assert.equal(tool?.bytes, 0);
    assert.deepEqual(
      (tool?.actions ?? []).filter((one) => one.effect !== "ReportOnly").map((one) => one.id),
      [],
    );
    assert.equal(other?.bytes, 7_000);
    assert.deepEqual(
      other?.actions?.map((one) => one.id),
      [clear("other", OTHER)],
    );
    const after = (await env.run(latestMeasure))?.categories.find(
      (one) => one.category === "DevTools",
    );
    assert.equal(after?.bytes, (before?.bytes ?? 0) - 5_000);
    assert.equal(after?.reclaimableBytes, (before?.reclaimableBytes ?? 0) - 5_000);
    await env.dispose();
  });
});

const NOW = EpochSeconds.make(1_800_000_000);

const stored: StoredItems = {
  snapshot: MeasureSnapshotId.make(1),
  takenAt: NOW,
  items: [
    measureItem({
      category: "Apps",
      key: "appFootprint/a",
      label: "A",
      bytes: 900,
      reclaimableBytes: 900,
    }),
    measureItem({
      category: "Repos",
      key: "repos/r",
      label: "r",
      bytes: 1_000,
      reclaimableBytes: 700,
    }),
  ],
  claims: [
    {
      owner: "repos/r",
      path: AbsolutePath.make("/r"),
      facet: null,
      bytes: Bytes.make(300),
      unreadable: false,
      node: null,
    },
    {
      owner: "repos/r",
      path: AbsolutePath.make("/r/wt"),
      facet: null,
      bytes: Bytes.make(100),
      unreadable: false,
      node: "wt" as never,
    },
    {
      owner: "repos/r",
      path: AbsolutePath.make("/r/wt/node_modules"),
      facet: null,
      bytes: Bytes.make(600),
      unreadable: false,
      node: "deps" as never,
    },
  ],
  actions: [],
  nodes: [
    {
      owner: "repos/r",
      id: "wt" as never,
      parent: null,
      label: "wt",
      facts: { _tag: "Repo" } as never,
      holder: null,
    },
    {
      owner: "repos/r",
      id: "deps" as never,
      parent: { _tag: "Node", id: "wt" } as never,
      label: "deps",
      facts: { _tag: "Repo" } as never,
      holder: null,
    },
  ],
};

describe("law D2: whole removals take their owner, or their node and what is under it", () => {
  test("an app whose caches went frees that much less by its removal", () => {
    const uninstall = {
      owner: "appFootprint/p",
      id: "uninstall" as never,
      kind: "Uninstall" as never,
      mode: "Default",
      alternativeOf: null,
      preselect: false,
      risk: "High",
      regenerates: "Lost",
      frees: Bytes.make(98),
      why: "w",
      details: null,
      effect: "Trash",
      hint: null,
      open: null,
      node: null,
      due: true,
      facts: null,
    } as unknown as StoredItems["actions"][number];
    const app = { ...stored, actions: [uninstall] };
    const done = [
      {
        owner: "appFootprint/p",
        action: "caches",
        category: "Apps",
        frees: 68,
        removesOwner: false,
        wholeNode: null,
      },
    ] as const;
    const settled = settledItems(app, done, (action) => action.kind === "Uninstall");
    assert.deepEqual(
      settled.actions.map((one) => one.frees),
      [30],
    );
  });

  test("an uninstalled app is not shown; a removed worktree takes its dependencies", () => {
    const settled = settledItems(stored, [
      {
        owner: "appFootprint/a",
        action: "x",
        category: "Apps",
        frees: 900,
        removesOwner: true,
        wholeNode: null,
      },
      {
        owner: "repos/r",
        action: "y",
        category: "Repos",
        frees: 700,
        removesOwner: false,
        wholeNode: "wt",
      },
    ]);
    assert.deepEqual(
      settled.items.map((item) => [item.key, item.bytes, item.reclaimableBytes]),
      [["repos/r", 300, 0]],
    );
    assert.deepEqual(
      settled.claims.map((claim) => claim.path),
      ["/r"],
    );
    assert.deepEqual(settled.nodes, []);
    assert.deepEqual(settledItems(stored, []), stored);
  });
});
