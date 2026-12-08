// What the Disk panel says a cleanup frees agrees with what measuring says is
// reclaimable, and with what "Clean up…" would propose: a driver's action
// whose switch is off (here sources.caches) counts only as potential, until
// the switch is on; the Overview's rows of what a run frees now add up to the
// measurement's reclaimable total, and the bottom bar's badge says that
// total, never the potential.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { freedBy } from "../src/text/describe.ts";
import { measure } from "../src/workflows/measure.ts";
import { scan } from "../src/workflows/scan.ts";
import { categoryRows, cleanUpLabel } from "../plugin/src/gui/disk/categoryModel.ts";
import { badgeLabel } from "../plugin/src/gui/diskBadge.ts";
import type { MeasureView } from "../plugin/src/rpc.ts";
import { fakeDriver } from "./support/drivers.ts";
import { HOME, measured } from "./support/constants.ts";
import { makeWorld, START, WORKSPACE } from "./support/world.ts";

const CACHES = 7 * 1000 ** 3;
const TOOL_CACHE = AbsolutePath.make(`${HOME}/Library/Caches/tool`);

// devToolData's actions are planned with the caches switch (engine/switches.ts).
const world = async () => {
  const env = await makeWorld();
  const main = `${WORKSPACE}/main`;
  env.world.add(main, 120, START, {
    bytes: 10_000,
    artifacts: [`${main}/node_modules`, `${main}/dist`],
  });
  env.world.add(`${WORKSPACE}/main-wt`, 45, START, { main, branch: "feat", bytes: 4_000 });
  env.world.engine.drivers = [
    ...env.world.engine.drivers,
    fakeDriver("devToolData", [{ path: TOOL_CACHE, key: "tool" }]),
  ];
  env.world.engine.sizes.set(TOOL_CACHE, measured(CACHES));
  return env;
};

// What the Overview's rows say a run could reclaim, added up.
const rowsTotal = (view: MeasureView) =>
  categoryRows(view).reduce(
    (total, row) =>
      total + (row.reclaim._tag === "Frees" && row.reclaim.now ? row.reclaim.bytes : 0),
    0,
  );

// What "Clean up…" over everything would propose, added up.
const plannedTotal = (planned: ReadonlyArray<{ readonly spec: Parameters<typeof freedBy>[0] }>) =>
  planned.reduce((total, step) => total + freedBy(step.spec), 0);

const categoriesTotal = (view: MeasureView) =>
  view.categories.reduce((total, entry) => total + entry.reclaimableBytes, 0);

const devToolsRow = (view: MeasureView) => categoryRows(view).find((row) => row.key === "DevTools");

describe("the panel's reclaim total", () => {
  test("with the switch off it is potential: in no row's total, no step, no badge", async () => {
    const env = await world();
    const view = await env.run(measure);
    const planned = (await env.run(scan({ _tag: "All" }))).planned;

    assert.equal(rowsTotal(view), view.reclaimableBytes);
    assert.equal(categoriesTotal(view), view.reclaimableBytes);
    assert.equal(plannedTotal(planned), view.reclaimableBytes);
    assert.ok(view.reclaimableBytes > 0);
    const off = devToolsRow(view)?.reclaim;
    assert.deepEqual(off?._tag === "Frees" ? [off.bytes, off.now] : null, [CACHES, false]);
    assert.ok(!planned.some((step) => step.subject === TOOL_CACHE));
    assert.ok(view.reclaimableBytes < CACHES, "the potential is not in the total");
    assert.doesNotMatch(badgeLabel(view, false), /7\.\d GB/);
    assert.match(cleanUpLabel(view), /^Clean up… ~/);
    await env.dispose();
  });

  test("with the switch on it is reclaimable, in the rows, the steps and the badge", async () => {
    const env = await world();
    env.world.file = { ...env.world.file, sources: { caches: true } };
    const view = await env.run(measure);
    const planned = (await env.run(scan({ _tag: "All" }))).planned;

    assert.equal(rowsTotal(view), view.reclaimableBytes);
    assert.equal(categoriesTotal(view), view.reclaimableBytes);
    assert.equal(plannedTotal(planned), view.reclaimableBytes);
    const row = devToolsRow(view);
    assert.deepEqual(row?.reclaim._tag === "Frees" ? [row.reclaim.bytes, row.reclaim.now] : null, [
      CACHES,
      true,
    ]);
    const driven = planned.filter((step) => step.subject === TOOL_CACHE);
    assert.deepEqual(
      driven.map((step) => freedBy(step.spec)),
      [CACHES],
    );
    assert.ok(view.reclaimableBytes >= CACHES);
    assert.match(badgeLabel(view, false), /to reclaim$/);
    await env.dispose();
  });
});
