// A cleanup started from the measurement the owner looked at (`apply
// --from-measure`): a run of exactly the chosen actions, made of what the
// measurement kept, without surveying again; each step checked by its driver
// right before it acts. A measurement too old, from another config or another
// machine is refused, and a refusal makes no run.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Exit } from "effect";
import { MachineId } from "../src/domain/machineIdentity.ts";
import {
  AbsolutePath,
  ConfigRevisionId,
  EpochSeconds,
  MeasureSnapshotId,
} from "../src/domain/primitives.ts";
import type { Step } from "../src/domain/step.ts";
import {
  applyFromMeasure,
  type FromMeasure,
  snapshotRefusal,
} from "../src/workflows/fromMeasure.ts";
import { latestItems, measure } from "../src/workflows/measure.ts";
import { latestRun } from "../src/workflows/views.ts";
import { fakeDriver, type FakeDriverOptions } from "./support/drivers.ts";
import { HOME, measured } from "./support/constants.ts";
import { configFile, MACHINE, makeWorld, START } from "./support/world.ts";

const TOOL = AbsolutePath.make(`${HOME}/Library/Caches/tool`);
const OTHER = AbsolutePath.make(`${HOME}/Library/Caches/other`);
const HOUR = 3600;

const clear = (key: string, path: string) => `devToolData/${key}/ClearCache/${path}`;
const remove = (key: string, path: string) => `devToolData/${key}/Remove/${path}`;

// A world whose devToolData driver owns two cache folders, measured.
const measuredWorld = async (options: FakeDriverOptions = {}) => {
  const env = await makeWorld();
  env.world.file = { ...env.world.file, sources: { caches: true } };
  env.world.engine.drivers = [
    fakeDriver(
      "devToolData",
      [
        { path: TOOL, key: "tool" },
        { path: OTHER, key: "other" },
      ],
      options,
    ),
  ];
  env.world.engine.sizes.set(TOOL, measured(5_000));
  env.world.engine.sizes.set(OTHER, measured(7_000));
  // What its steps moved to the Trash or deleted, in the order they acted (engine/disposal.ts
  // decides which; tests/disposal.test.ts judges that).
  const acted: Array<AbsolutePath> = [];
  env.world.engine.host = { home: HOME, trashed: acted, removed: acted };
  const view = await env.run(measure);
  return { env, snapshot: MeasureSnapshotId.make(view.snapshot) };
};

const choosing = (
  snapshot: MeasureSnapshotId,
  select: FromMeasure["select"],
  extra: Partial<FromMeasure> = {},
): FromMeasure => ({
  snapshot,
  select,
  confirmDestructive: [],
  discardChanges: false,
  hold: false,
  ...extra,
});

const stateOf = (step: Step) =>
  step.state._tag === "Invalidated" ? `Invalidated: ${step.state.reason}` : step.state._tag;

describe("a cleanup started from the measurement", () => {
  test("runs exactly the chosen actions: nothing else is in the run, nothing put off", async () => {
    const { env, snapshot } = await measuredWorld();
    const view = await env.run(applyFromMeasure(choosing(snapshot, [clear("tool", TOOL)])));
    assert.deepEqual(
      view.steps.map((step) => [step.subject, stateOf(step)]),
      [[TOOL, "Done"]],
    );
    assert.deepEqual(env.world.engine.host.trashed, [TOOL]);
    await env.dispose();
  });

  test("held, it records the decisions and acts on none", async () => {
    const { env, snapshot } = await measuredWorld();
    const select = [clear("tool", TOOL), clear("other", OTHER)];
    const view = await env.run(applyFromMeasure(choosing(snapshot, select, { hold: true })));
    assert.deepEqual(
      view.steps.map((step) =>
        step.state._tag === "Approved" ? step.state.approval.decision : step.state._tag,
      ),
      ["Trash", "Trash"],
    );
    assert.deepEqual(env.world.engine.host.trashed, []);
    await env.dispose();
  });

  test("a step whose facts changed since the measurement is skipped, with why", async () => {
    const { env, snapshot } = await measuredWorld();
    // Another driver claims the folder just as strongly now: nobody owns it.
    env.world.engine.drivers = [
      ...env.world.engine.drivers,
      fakeDriver("homebrew", [{ path: TOOL, key: "brew" }]),
    ];
    const view = await env.run(applyFromMeasure(choosing(snapshot, [clear("tool", TOOL)])));
    assert.match(view.steps.map((step) => stateOf(step)).join(), /Invalidated: .*not owned by/);
    assert.deepEqual(env.world.engine.host.trashed, []);
    await env.dispose();
  });

  test("a measurement older than the bound is refused, and no run is made", async () => {
    const { env, snapshot } = await measuredWorld();
    await env.at(START + 25 * HOUR);
    const refused = await env.run(
      Effect.exit(applyFromMeasure(choosing(snapshot, [clear("tool", TOOL)]))),
    );
    assert.ok(Exit.isFailure(refused));
    assert.match(String(refused.cause), /older than 24 h: measure again/);
    assert.equal(await env.run(latestRun), null);
    // The bound is the owner's (config.json measure_max_age_hours).
    await env.setConfig({ measure_max_age_hours: 48 });
    const changed = await env.run(
      Effect.exit(applyFromMeasure(choosing(snapshot, [clear("tool", TOOL)]))),
    );
    assert.match(String(Exit.isFailure(changed) ? changed.cause : ""), /config.json changed/);
    assert.deepEqual(env.world.engine.host.trashed, []);
    await env.dispose();
  });

  test("a config changed since the measurement is refused", async () => {
    const { env, snapshot } = await measuredWorld();
    await env.setConfig({ apps: { unused_days: 400 } });
    const refused = await env.run(
      Effect.exit(applyFromMeasure(choosing(snapshot, [clear("tool", TOOL)]))),
    );
    assert.match(String(Exit.isFailure(refused) ? refused.cause : ""), /config.json changed/);
    assert.equal(await env.run(latestRun), null);
    await env.dispose();
  });

  test("an action the measurement does not have, or no action, is refused", async () => {
    const { env, snapshot } = await measuredWorld();
    const unknown = await env.run(
      Effect.exit(applyFromMeasure(choosing(snapshot, ["devToolData/x/ClearCache/x"]))),
    );
    assert.match(String(Exit.isFailure(unknown) ? unknown.cause : ""), /has no action/);
    const none = await env.run(Effect.exit(applyFromMeasure(choosing(snapshot, []))));
    assert.match(String(Exit.isFailure(none) ? none.cause : ""), /--select/);
    const missing = await env.run(
      Effect.exit(applyFromMeasure(choosing(MeasureSnapshotId.make(99), [clear("tool", TOOL)]))),
    );
    assert.match(String(Exit.isFailure(missing) ? missing.cause : ""), /no measurement 99/);
    assert.equal(await env.run(latestRun), null);
    await env.dispose();
  });

  test("what removes something for good goes only confirmed; both modes of one item never at once", async () => {
    const { env, snapshot } = await measuredWorld({ deeper: true });
    const deeper = remove("tool", TOOL);
    // Unconfirmed, it waits undecided: the run asks (run-robust.test.ts).
    const unconfirmed = await env.run(applyFromMeasure(choosing(snapshot, [deeper])));
    assert.deepEqual(
      unconfirmed.steps.map((step) => stateOf(step)),
      ["Proposed"],
    );
    assert.deepEqual(env.world.engine.host.trashed, []);
    // Both ways chosen: neither is decided; the run asks which.
    const both = await env.run(
      applyFromMeasure(
        choosing(snapshot, [clear("tool", TOOL), deeper], { confirmDestructive: [deeper] }),
      ),
    );
    assert.deepEqual(
      both.steps.map((step) => stateOf(step)),
      ["Proposed", "Proposed"],
    );
    assert.deepEqual(env.world.engine.host.trashed, []);
    const view = await env.run(
      applyFromMeasure(choosing(snapshot, [deeper], { confirmDestructive: [deeper] })),
    );
    assert.deepEqual(
      view.steps.map((step) => stateOf(step)),
      ["Done"],
    );
    assert.deepEqual(env.world.engine.host.trashed, [TOOL]);
    // The run remembers the measurement it was started from.
    assert.equal(view.run.snapshot, snapshot);
    await env.dispose();
  });
});

describe("a cleanup started from owners' stops", () => {
  test("each owner's item says its stops, the same ones a run expands", async () => {
    const { env } = await measuredWorld({ deeper: true });
    const items = await env.run(latestItems("DevTools"));
    const tool = items?.items.find((item) => item.key === "devToolData/tool");
    assert.deepEqual(
      tool?.stops?.map((stop) => [stop.id, stop.actions, stop.destructive, stop.frees]),
      [
        ["Safe", [clear("tool", TOOL)], false, 5_000],
        ["Deeper", [remove("tool", TOOL)], true, 5_000],
      ],
    );
    await env.dispose();
  });

  test("a stop runs its actions; plain action ids beside it still work", async () => {
    const { env, snapshot } = await measuredWorld();
    const view = await env.run(
      applyFromMeasure(
        choosing(snapshot, [{ owner: "devToolData/tool", stop: "Safe" }, clear("other", OTHER)]),
      ),
    );
    assert.deepEqual(
      view.steps.map((step) => [step.subject, stateOf(step)]),
      [
        [TOOL, "Done"],
        [OTHER, "Done"],
      ],
    );
    await env.dispose();
  });

  test("confirming every Destructive action of the selection lets the deeper stop act", async () => {
    const { env, snapshot } = await measuredWorld({ deeper: true });
    const deeper = { owner: "devToolData/tool", stop: "Deeper" } as const;
    const unconfirmed = await env.run(applyFromMeasure(choosing(snapshot, [deeper])));
    assert.deepEqual(
      unconfirmed.steps.map((step) => stateOf(step)),
      ["Proposed"],
    );
    const view = await env.run(
      applyFromMeasure(choosing(snapshot, [deeper], { confirmDestructive: "All" })),
    );
    assert.deepEqual(
      view.steps.map((step) => stateOf(step)),
      ["Done"],
    );
    assert.deepEqual(env.world.engine.host.trashed, [TOOL]);
    await env.dispose();
  });

  test("a stop the owner does not have is refused, and no run is made", async () => {
    const { env, snapshot } = await measuredWorld();
    const refused = await env.run(
      Effect.exit(
        applyFromMeasure(choosing(snapshot, [{ owner: "devToolData/tool", stop: "Whole" }])),
      ),
    );
    assert.match(String(Exit.isFailure(refused) ? refused.cause : ""), /has no Whole stop/);
    assert.equal(await env.run(latestRun), null);
    await env.dispose();
  });
});

describe("whether a run may start from a measurement", () => {
  const now = {
    at: EpochSeconds.make(START),
    maxAge: 24 * HOUR,
    machine: MACHINE.id,
    file: configFile,
  };
  const snapshot = {
    id: MeasureSnapshotId.make(7),
    takenAt: EpochSeconds.make(START - HOUR),
    machine: MACHINE.id,
    configRevision: ConfigRevisionId.make(3),
    measuredWith: configFile,
  };

  test("one taken here, with this config, within the bound may", () => {
    assert.equal(snapshotRefusal(snapshot, now), null);
    assert.equal(
      snapshotRefusal({ ...snapshot, takenAt: EpochSeconds.make(START - 24 * HOUR) }, now),
      null,
    );
  });

  test("the config written another way is the same config: keys and lists in another order", () => {
    const reordered = JSON.parse(
      JSON.stringify({
        apps: configFile.apps,
        repos: { ...configFile.repos, roots: [...configFile.repos.roots].toReversed() },
      }),
    ) as typeof configFile;
    assert.equal(
      snapshotRefusal({ ...snapshot, measuredWith: { ...configFile, ...reordered } }, now),
      null,
    );
  });

  test("another machine's, one with no config recorded, or another config is measured again", () => {
    const elsewhere = { ...snapshot, machine: MachineId.make("mac:OTHER") };
    assert.match(snapshotRefusal(elsewhere, now) ?? "", /another machine: measure again/);
    assert.match(
      snapshotRefusal({ ...snapshot, measuredWith: null }, now) ?? "",
      /config.json changed since measurement 7 was taken: measure again/,
    );
    const changed = { ...configFile, apps: { ...configFile.apps, unused_days: 400 } };
    assert.equal(
      snapshotRefusal({ ...snapshot, measuredWith: changed }, now),
      `config.json changed since measurement 7 was taken (apps.unused_days: 400 -> ${configFile.apps.unused_days}): measure again`,
    );
  });
});
