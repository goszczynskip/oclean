// A driver's action through a whole run: planned as a DriverAction that
// waits for consent, verified by its driver right before it runs (with the
// engine's own refusal checked again against who owns what now, and every
// guard tri-state: "could not tell" stops it), executed by its driver; kept
// actions are neither planned nor run; a path two drivers claim equally needs
// the owner's decision, which config.json's `ownership` gives.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect } from "effect";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { ALL } from "../src/domain/records.ts";
import type { Decision, Step } from "../src/domain/step.ts";
import { applyNew } from "../src/workflows/apply.ts";
import { continueRun } from "../src/workflows/consent.ts";
import { measure } from "../src/workflows/measure.ts";
import { scan } from "../src/workflows/scan.ts";
import { fakeDriver, type FakeDriverOptions } from "./support/drivers.ts";
import { HOME, measured } from "./support/constants.ts";
import { passingProbes } from "./support/engine.ts";
import { makeWorld } from "./support/world.ts";
import { deciding } from "./support/decisions.ts";

const TOOL = AbsolutePath.make(`${HOME}/Library/Caches/tool`);

const quiet = { _tag: "Quiet" } as const;

// A world whose devToolData driver owns TOOL, with caches switched on.
const world = async (options: FakeDriverOptions = {}) => {
  const env = await makeWorld();
  env.world.file = { ...env.world.file, sources: { caches: true } };
  env.world.engine.drivers = [fakeDriver("devToolData", [{ path: TOOL, key: "tool" }], options)];
  env.world.engine.sizes.set(TOOL, measured(5_000));
  // What its steps moved to the Trash or deleted, in the order they acted (engine/disposal.ts
  // decides which; tests/disposal.test.ts judges that).
  const acted: Array<AbsolutePath> = [];
  env.world.engine.host = { home: HOME, trashed: acted, removed: acted };
  return env;
};

const driven = (steps: ReadonlyArray<Step>) =>
  steps.filter((step) => step.spec._tag === "DriverAction");

const decide = async (env: Awaited<ReturnType<typeof world>>, decision: Decision = "Trash") => {
  const run = await env.run(applyNew(ALL, quiet));
  const steps = driven(run.steps);
  const view = await env.run(continueRun(run.run.id, deciding(steps, decision)));
  return { planned: steps, after: driven(view.steps) };
};

const modeOf = (step: Step) =>
  step.spec._tag === "DriverAction" ? (step.spec.mode ?? "Default") : null;

// A world where devToolData and homebrew claim TOOL just as strongly.
const contested = async () => {
  const env = await world();
  env.world.engine.drivers = [
    ...env.world.engine.drivers,
    fakeDriver("homebrew", [{ path: TOOL, key: "brew", label: "Homebrew" }]),
  ];
  return env;
};

// What each candidate of the first conflict would free.
const candidateFrees = (view: {
  readonly conflicts: ReadonlyArray<{
    readonly candidates: ReadonlyArray<{
      readonly driver: string;
      readonly actions: ReadonlyArray<{ readonly frees: number | null }>;
    }>;
  }>;
}) =>
  (view.conflicts[0]?.candidates ?? []).map((one) => [
    one.driver,
    one.actions.map((action) => action.frees),
  ]);

const stateOf = (step: Step | undefined) =>
  step?.state._tag === "Invalidated" ? `Invalidated: ${step.state.reason}` : step?.state._tag;

describe("a driver's step", () => {
  test("waits for consent, then its driver verifies and runs it", async () => {
    const env = await world();
    const { planned, after } = await decide(env);
    assert.deepEqual(
      planned.map((step) => [step.subject, step.state._tag]),
      [[TOOL, "Proposed"]],
    );
    assert.equal(stateOf(after[0]), "Done");
    assert.deepEqual(env.world.engine.host.trashed, [TOOL]);
    await env.dispose();
  });

  test("the engine's refusal is checked again right before it runs", async () => {
    const env = await world();
    const run = await env.run(applyNew(ALL, quiet));
    // Since planning, another driver claims the folder just as strongly:
    // nobody owns it until the owner decides, so the action may not touch it.
    env.world.engine.drivers = [
      ...env.world.engine.drivers,
      fakeDriver("homebrew", [{ path: TOOL, key: "brew" }]),
    ];
    const view = await env.run(continueRun(run.run.id, deciding(driven(run.steps), "Trash")));
    assert.match(stateOf(driven(view.steps)[0]) ?? "", /not owned by tool/);
    assert.deepEqual(env.world.engine.host.trashed, []);
    await env.dispose();
  });

  test("a guard that could not tell stops it, and says so", async () => {
    const env = await world({ guards: [{ _tag: "NoOpenHandles", paths: [TOOL] }] });
    env.world.engine.probes = { ...passingProbes, openFiles: () => Effect.succeed(null) };
    const { after } = await decide(env);
    assert.equal(stateOf(after[0]), "Invalidated: could not tell: lsof");
    assert.deepEqual(env.world.engine.host.trashed, []);
    await env.dispose();
  });

  test("a driver no longer registered: its step does not run", async () => {
    const env = await world();
    const run = await env.run(applyNew(ALL, quiet));
    env.world.engine.drivers = [];
    const view = await env.run(continueRun(run.run.id, deciding(driven(run.steps), "Trash")));
    assert.equal(
      stateOf(driven(view.steps)[0]),
      "Invalidated: its driver devToolData is not available here",
    );
    await env.dispose();
  });

  test("kept, it is neither planned again nor run", async () => {
    const env = await world();
    await decide(env, "KeepForever");
    const again = await env.run(scan(ALL));
    assert.deepEqual(driven(again.planned as never), []);
    assert.ok(again.skipped.some((one) => one.path === TOOL && one.reason === "it is kept"));
    await env.dispose();
  });

  test("its switch off, it is not planned, only measured as potential", async () => {
    const env = await world();
    env.world.file = { ...env.world.file, sources: { caches: false } };
    const planned = await env.run(scan(ALL));
    assert.ok(!planned.planned.some((step) => step.spec._tag === "DriverAction"));
    env.world.file = { ...env.world.file, sources: { caches: true } };
    const switchedOn = await env.run(scan(ALL));
    assert.ok(switchedOn.planned.some((step) => step.spec._tag === "DriverAction"));
    await env.dispose();
  });
});

describe("two modes of one item", () => {
  test("both are planned; choosing both is refused, one of them runs", async () => {
    const env = await world({ deeper: true });
    const run = await env.run(applyNew(ALL, quiet));
    const steps = driven(run.steps);
    assert.deepEqual(
      steps.map((step) => modeOf(step)),
      ["Default", "Deeper"],
    );
    // The Deeper one loses what it keeps (Lost): it runs only confirmed.
    const deeper = steps.find((step) => modeOf(step) === "Deeper");
    const both = await env.run(
      Effect.exit(
        continueRun(run.run.id, {
          ...deciding(steps, "Trash"),
          confirmDestructive: deeper ? [deeper.no] : [],
        }),
      ),
    );
    assert.match(JSON.stringify(both), /are alternatives: choose one/);
    const unconfirmed = deciding(deeper ? [deeper] : [], "Trash");
    const refused = await env.run(Effect.exit(continueRun(run.run.id, unconfirmed)));
    assert.match(JSON.stringify(refused), /removes something for good/);
    const view = await env.run(
      continueRun(
        run.run.id,
        deciding(deeper ? [deeper] : [], "Trash", {
          confirmDestructive: deeper ? [deeper.no] : [],
        }),
      ),
    );
    assert.equal(stateOf(driven(view.steps).find((step) => step.no === deeper?.no)), "Done");
    assert.deepEqual(env.world.engine.host.trashed, [TOOL]);
    await env.dispose();
  });
});

describe("a path two drivers claim equally", () => {
  test("needs the owner's decision: nothing planned, both candidates shown", async () => {
    const env = await contested();
    const planned = await env.run(scan(ALL));
    assert.ok(!planned.planned.some((step) => step.spec._tag === "DriverAction"));
    assert.ok(
      planned.skipped.some(
        (one) =>
          one.path === TOOL &&
          one.reason ===
            "needs your decision: which driver should handle this path (devToolData or homebrew)",
      ),
    );
    const view = await env.run(measure);
    assert.equal(view.conflicts.length, 1);
    assert.equal(view.conflicts[0]?.decided, null);
    assert.equal(view.conflicts[0]?.bytes, 5_000);
    assert.deepEqual(candidateFrees(view), [
      ["devToolData", [5_000]],
      ["homebrew", [5_000]],
    ]);
    await env.dispose();
  });

  test("the owner's choice in config.json gives it to that driver", async () => {
    const env = await contested();
    await env.setConfig({ ownership: { "~/Library/Caches/tool": "homebrew" } as never });
    const planned = await env.run(scan(ALL));
    const steps = planned.planned.filter((step) => step.spec._tag === "DriverAction");
    assert.deepEqual(
      steps.map((step) => (step.spec._tag === "DriverAction" ? step.spec.driver : null)),
      ["homebrew"],
    );
    const view = await env.run(measure);
    assert.equal(view.conflicts[0]?.decided, "homebrew");
    await env.dispose();
  });
});

describe("one action per id", () => {
  test("the same proposal made twice for one owner (a reason per branch) is one", async () => {
    const env = await world();
    const once = fakeDriver("devToolData", [{ path: TOOL, key: "tool" }]);
    env.world.engine.drivers = [
      {
        ...once,
        propose: (view, context) =>
          Effect.map(once.propose(view, context), (all) => [...all, ...all]),
      },
    ];
    const view = await env.run(measure);
    const run = await env.run(applyNew(ALL, quiet));
    assert.equal(driven(run.steps).length, 1);
    assert.equal(view.conflicts.length, 0);
    await env.dispose();
  });
});
