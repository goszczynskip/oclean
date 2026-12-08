// A cleanup run that holds up: each step's driver verifies it right before it
// acts (Verifying), what it frees is measured (allocated blocks of its targets
// before and after), and what needs the owner is asked, every driver alike
// (domain/ask.ts): something in the way (an app open, a simulator booted)
// before the run and while it runs, removing something for good, both ways
// of one item. The run does not stop for an ask: those steps wait, the other
// drivers' go on; answering resolves, retries, skips, confirms or chooses on
// the same run. A run can be paused and resumed; one cut short resumes, its
// step being verified waits again; the Trash finding a file gone is no
// failure.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect } from "effect";
import { AbsolutePath, MeasureSnapshotId, type RunId } from "../src/domain/primitives.ts";
import type { Step } from "../src/domain/step.ts";
import type { Guard } from "../src/engine/guard.ts";
import type { ProcessLine } from "../src/engine/guardEval.ts";
import { Store } from "../src/store/Store.ts";
import { simulatorBlocker } from "../src/domain/blocker.ts";
import { blockerAsk } from "../src/workflows/askDerive.ts";
import { answerAsk, pauseRun } from "../src/workflows/asks.ts";
import { preflight } from "../src/workflows/blockers.ts";
import { continueRun } from "../src/workflows/consent.ts";
import { applyFromMeasure, type FromMeasure } from "../src/workflows/fromMeasure.ts";
import { measure } from "../src/workflows/measure.ts";
import { latestRun, viewRun } from "../src/workflows/views.ts";
import { fakeDriver } from "./support/drivers.ts";
import { HOME, measured } from "./support/constants.ts";
import { passingProbes } from "./support/engine.ts";
import { makeWorld } from "./support/world.ts";

const TOOL = AbsolutePath.make(`${HOME}/Library/Caches/tool`);
const OTHER = AbsolutePath.make(`${HOME}/Library/Caches/other`);
const BREW = AbsolutePath.make(`${HOME}/Library/Caches/Homebrew`);
const clear = (driver: string, key: string, path: string) => `${driver}/${key}/ClearCache/${path}`;
const TOOLS = [clear("devToolData", "tool", TOOL), clear("devToolData", "other", OTHER)];
const BREWS = clear("homebrew", "brew", BREW);

const xcodeIdle: Guard = {
  _tag: "ProcessNotRunning",
  bundleIds: [],
  names: ["Xcode"],
  bundlePaths: [],
};

const XCODE: ProcessLine = {
  pid: 7,
  name: "Xcode",
  args: "/Applications/Xcode.app/Contents/MacOS/Xcode",
  launch: { _tag: "App", bundle: AbsolutePath.make("/Applications/Xcode.app") },
};

interface Setup {
  readonly guards?: ReadonlyArray<Guard>;
  readonly deeper?: boolean;
}

// devToolData owns two cache folders (with the guards given), homebrew one.
const measuredWorld = async (setup: Setup = {}) => {
  const env = await makeWorld();
  env.world.file = { ...env.world.file, sources: { caches: true } };
  env.world.engine.drivers = [
    fakeDriver(
      "devToolData",
      [
        { path: TOOL, key: "tool" },
        { path: OTHER, key: "other" },
      ],
      { guards: setup.guards ?? [], deeper: setup.deeper ?? false },
    ),
    fakeDriver("homebrew", [{ path: BREW, key: "brew" }]),
  ];
  env.world.engine.sizes.set(TOOL, measured(5_000));
  env.world.engine.sizes.set(OTHER, measured(7_000));
  env.world.engine.sizes.set(BREW, measured(9_000));
  // What its steps moved to the Trash or deleted, in the order they acted (engine/disposal.ts
  // decides which; tests/disposal.test.ts judges that).
  const acted: Array<AbsolutePath> = [];
  env.world.engine.host = {
    home: HOME,
    trashed: acted,
    removed: acted,
    // What du would say: a file inside each folder.
    allocated: new Map([
      [`${TOOL}/a`, 4_096],
      [`${OTHER}/b`, 8_192],
    ]),
  };
  const view = await env.run(measure);
  return { env, snapshot: MeasureSnapshotId.make(view.snapshot) };
};

const choosing = (
  snapshot: MeasureSnapshotId,
  select: ReadonlyArray<string>,
  extra: Partial<FromMeasure> = {},
): FromMeasure => ({
  snapshot,
  select,
  confirmDestructive: [],
  discardChanges: false,
  hold: false,
  ...extra,
});

const running = (lines: ReadonlyArray<ProcessLine>) => ({
  ...passingProbes,
  processes: Effect.succeed(lines),
  bundleIdAt: (bundle: AbsolutePath) =>
    Effect.succeed(bundle === "/Applications/Xcode.app" ? "com.apple.dt.Xcode" : null),
});

const continuing = { decide: [], undecide: [], discardChanges: false, hold: false } as const;

const stateOf = (step: Step) => step.state._tag;

const answering = (run: RunId, ask: string, option: string) => answerAsk({ run, ask, option });

describe("what a step frees", () => {
  test("is measured: the allocated blocks of its targets before it acts, less those after", async () => {
    const { env, snapshot } = await measuredWorld();
    const view = await env.run(applyFromMeasure(choosing(snapshot, TOOLS)));
    assert.deepEqual(
      view.steps.map((step) =>
        step.state._tag === "Done" ? step.state.outcome.freed : step.state._tag,
      ),
      [
        { _tag: "Measured", bytes: 4_096 },
        { _tag: "Measured", bytes: 8_192 },
      ],
    );
    assert.deepEqual(view.progress.totals, {
      freed: 12_288,
      done: 2,
      skipped: 0,
      failed: 0,
      waiting: 0,
    });
    await env.dispose();
  });

  test("a file the Trash finds gone is no failure: the step says so", async () => {
    const { env, snapshot } = await measuredWorld();
    env.world.engine.host = { ...env.world.engine.host, gone: [TOOL] };
    const view = await env.run(applyFromMeasure(choosing(snapshot, [TOOLS[0] ?? ""])));
    const [step] = view.steps;
    assert.equal(step?.state._tag, "Done");
    assert.equal(step?.state._tag === "Done" ? step.state.outcome.note : null, "1 already gone");
    await env.dispose();
  });

  test("every path the Trash refuses fails the step, with why", async () => {
    const { env, snapshot } = await measuredWorld();
    const refused = { [TOOL]: "Operation not permitted" };
    env.world.engine.host = { ...env.world.engine.host, refused };
    const view = await env.run(applyFromMeasure(choosing(snapshot, [TOOLS[0] ?? ""])));
    const [step] = view.steps;
    assert.equal(
      step?.state._tag === "Failed" ? step.state.error : null,
      "1 kept: Operation not permitted",
    );
    await env.dispose();
  });
});

describe("what is in the way, before a cleanup", () => {
  test("every app to close in one ask, each other blocker its own, with every chosen action it holds", async () => {
    const { env, snapshot } = await measuredWorld({
      guards: [xcodeIdle, { _tag: "NoBootedSimulator" }],
    });
    env.world.engine.probes = { ...running([XCODE]), bootedSimulators: Effect.succeed(2) };
    const { asks } = await env.run(preflight(snapshot, [...TOOLS, BREWS]));
    assert.deepEqual(
      asks.map((ask) => [ask.id, ask.run, ask.kind, ask.title, ask.steps.toSorted()]),
      [
        ["blocker:apps:com.apple.dt.Xcode", null, "Blocker", "Xcode is running", TOOLS.toSorted()],
        [
          "blocker:devToolData:simulators",
          null,
          "Blocker",
          "2 simulators are booted",
          TOOLS.toSorted(),
        ],
      ],
    );
    assert.match(
      asks[0]?.detail ?? "",
      new RegExp(`^Close it to clean what it holds: Xcode \\(${TOOLS.length} items\\)\\.`),
    );
    assert.equal(
      blockerAsk(null, "xcode", simulatorBlocker(1), ["a"]).detail,
      "1 item waits for it",
    );
    assert.deepEqual(
      asks[0]?.options.map((one) => [one.id, one.label, one.effect, one.primary]),
      [
        ["resolve", "Close Xcode", "Resolve", true],
        ["retry", "Try again", "Retry", false],
        ["skip", "Skip these", "Skip", false],
      ],
    );
    // Resolving it before the run: the app is closed as its profile says (its Quit), nothing else.
    const answered = await env.run(
      answerAsk({ run: null, ask: asks[0]?.id ?? "", option: "resolve" }),
    );
    assert.deepEqual([answered.run, env.world.controlled], [null, ["quit com.apple.dt.Xcode"]]);
    env.world.engine.probes = passingProbes;
    assert.deepEqual((await env.run(preflight(snapshot, TOOLS))).asks, []);
    assert.equal(await env.run(latestRun), null);
    await env.dispose();
  });

  test("a process that is no app's is named for the owner to end: try again once they did", async () => {
    const { env, snapshot } = await measuredWorld({
      guards: [{ ...xcodeIdle, names: ["xcodebuild"] }],
    });
    env.world.engine.probes = running([
      {
        pid: 9,
        name: "xcodebuild",
        args: "/usr/bin/xcodebuild",
        launch: { _tag: "Started", by: "Terminal" },
      },
    ]);
    const { asks } = await env.run(preflight(snapshot, [TOOLS[0] ?? ""]));
    const effects = (ask: (typeof asks)[number]) =>
      ask.options.map((one) => [one.effect, one.primary]);
    assert.deepEqual(
      asks.map((ask) => [ask.id, effects(ask)]),
      [
        [
          "blocker:devToolData:process:xcodebuild",
          [
            ["Retry", true],
            ["Skip", false],
          ],
        ],
      ],
    );
    await env.dispose();
  });
});

describe("what is in the way, while a cleanup runs", () => {
  test("its steps wait and the run asks; the other drivers go on; resolved, they act in the same run", async () => {
    const { env, snapshot } = await measuredWorld({ guards: [xcodeIdle] });
    env.world.engine.probes = running([XCODE]);
    const held = await env.run(applyFromMeasure(choosing(snapshot, [...TOOLS, BREWS])));
    assert.deepEqual(held.steps.map(stateOf), ["Held", "Held", "Done"]);
    assert.deepEqual(env.world.engine.host.trashed, [BREW]);
    const view = await env.run(viewRun(held.run.id));
    const [ask] = view.asks;
    assert.deepEqual(
      [ask?.id, ask?.run, ask?.driver, ask?.driverLabel, ask?.steps],
      ["blocker:apps:com.apple.dt.Xcode", "r1", "apps", "Apps", ["s1", "s2"]],
    );
    assert.deepEqual(
      view.progress.groups.map((group) => [group.driver, group.state, group.done, group.total]),
      [
        ["devToolData", "Blocked", 0, 2],
        ["homebrew", "Done", 1, 1],
      ],
    );
    // Quitting Xcode works: it is gone.
    env.world.quitting = () => {
      env.world.engine.probes = passingProbes;
      return { _tag: "Quit" };
    };
    const answered = await env.run(answering(held.run.id, ask?.id ?? "", "resolve"));
    assert.equal(answered.message, "com.apple.dt.Xcode: closed");
    assert.equal(answered.run?.run.id, held.run.id);
    assert.deepEqual(answered.run?.steps.map(stateOf), ["Done", "Done", "Done"]);
    assert.deepEqual(answered.run?.asks, []);
    assert.deepEqual(env.world.engine.host.trashed, [BREW, TOOL, OTHER]);
    await env.dispose();
  });

  test("an app that does not quit keeps them waiting, said why; skipped, they leave the run", async () => {
    const { env, snapshot } = await measuredWorld({ guards: [xcodeIdle] });
    env.world.engine.probes = running([XCODE]);
    env.world.quitting = () => ({ _tag: "StillRunning" });
    const held = await env.run(applyFromMeasure(choosing(snapshot, TOOLS)));
    const ask = "blocker:apps:com.apple.dt.Xcode";
    const answered = await env.run(answering(held.run.id, ask, "resolve"));
    assert.match(answered.message, /still running/);
    assert.deepEqual(answered.run?.steps.map(stateOf), ["Held", "Held"]);
    const skipped = await env.run(answering(held.run.id, ask, "skip"));
    assert.deepEqual(skipped.run?.steps.map(stateOf), ["Invalidated", "Invalidated"]);
    assert.deepEqual(skipped.run?.progress.totals.skipped, 2);
    assert.equal(skipped.run?.status, "Completed");
    // Answered: the ask is gone.
    const again = await env.run(Effect.exit(answering(held.run.id, ask, "retry")));
    assert.equal(again._tag, "Failure");
    assert.deepEqual(env.world.engine.host.trashed, []);
    await env.dispose();
  });
});

describe("what needs more than the choice", () => {
  test("removing something for good unconfirmed: the run asks, the others act; confirmed, it goes", async () => {
    const { env, snapshot } = await measuredWorld({ deeper: true });
    const deeper = `devToolData/tool/Remove/${TOOL}`;
    const ran = await env.run(applyFromMeasure(choosing(snapshot, [deeper, BREWS])));
    assert.deepEqual(ran.steps.map(stateOf), ["Proposed", "Done"]);
    const view = await env.run(viewRun(ran.run.id));
    assert.deepEqual(
      view.asks.map((ask) => [ask.id, ask.kind, ask.title, ask.steps]),
      [["confirm:devToolData:destructive", "Confirm", "Removes something for good", ["s1"]]],
    );
    const answered = await env.run(
      answering(ran.run.id, "confirm:devToolData:destructive", "confirm"),
    );
    assert.deepEqual(answered.run?.steps.map(stateOf), ["Done", "Done"]);
    assert.deepEqual(env.world.engine.host.trashed, [BREW, TOOL]);
    await env.dispose();
  });

  test("both ways of one item: the run asks which; the other leaves the run", async () => {
    const { env, snapshot } = await measuredWorld({ deeper: true });
    const base = TOOLS[0] ?? "";
    const deeper = `devToolData/tool/Remove/${TOOL}`;
    const ran = await env.run(applyFromMeasure(choosing(snapshot, [base, deeper])));
    const view = await env.run(viewRun(ran.run.id));
    const [ask] = view.asks;
    assert.deepEqual(
      [ask?.kind, ask?.steps, ask?.options.map((one) => [one.id, one.effect])],
      [
        "Choice",
        ["s1", "s2"],
        [
          ["s1", "Confirm"],
          ["s2", "Confirm"],
          ["skip", "Skip"],
        ],
      ],
    );
    const answered = await env.run(answering(ran.run.id, ask?.id ?? "", "s2"));
    assert.deepEqual(answered.run?.steps.map(stateOf), ["Withdrawn", "Done"]);
    await env.dispose();
  });
});

describe("pausing and resuming", () => {
  test("a paused run starts no step; resumed, it goes on", async () => {
    const { env, snapshot } = await measuredWorld();
    const held = await env.run(applyFromMeasure(choosing(snapshot, TOOLS, { hold: true })));
    const paused = await env.run(pauseRun(held.run.id));
    assert.deepEqual([paused.progress.paused, paused.progress.resumable], [true, true]);
    // An answer to a paused run records it and acts on nothing.
    const resumed = await env.run(continueRun(held.run.id, continuing));
    assert.deepEqual(resumed.steps.map(stateOf), ["Done", "Done"]);
    assert.equal(resumed.progress.paused, false);
    await env.dispose();
  });

  test("a run cut short waits to be resumed; its step being verified acts too", async () => {
    const { env, snapshot } = await measuredWorld();
    const held = await env.run(applyFromMeasure(choosing(snapshot, TOOLS, { hold: true })));
    // While the command that opened it holds the lock, it acts on it.
    assert.equal(held.progress.acting, true);
    const waiting = await env.run(viewRun(held.run.id));
    assert.deepEqual(
      [waiting.progress.resumable, waiting.progress.acting, waiting.progress.totals.waiting],
      [true, false, 2],
    );
    // Its process died while step 1 was being verified.
    await env.run(
      Effect.gen(function* () {
        const store = yield* Store;
        const [first] = yield* store.steps(held.run.id);
        if (first !== undefined) yield* store.move(first, { _tag: "verify" });
      }),
    );
    const resumed = await env.run(continueRun(held.run.id, continuing));
    assert.deepEqual(resumed.steps.map(stateOf), ["Done", "Done"]);
    const after = await env.run(viewRun(held.run.id));
    assert.deepEqual([after.status, after.progress.resumable], ["Completed", false]);
    assert.deepEqual(env.world.engine.host.trashed, [TOOL, OTHER]);
    await env.dispose();
  });
});
