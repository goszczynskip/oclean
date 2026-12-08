// The parts a robust run is made of, each on its own: which steps act side by
// side (lanes), what the Trash did with each path, what lsof's answers mean,
// when a tree too big to walk last changed, who owns what read once a minute,
// and quitting an app (never forced) or shutting simulators down.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { AbsolutePath, RunId, StepNo } from "../src/domain/primitives.ts";
import type { Step } from "../src/domain/step.ts";
import { actionId, type ActionProposal } from "../src/engine/action.ts";
import { AppInventory } from "../src/engine/drivers/appFootprint/inventory.ts";
import { GuardProbes, openProbe } from "../src/engine/guardEval.ts";
import { appBlocker } from "../src/domain/blocker.ts";
import { ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { macGuardProbes, openFrom, type Runner } from "../src/engine/macos/guardProbes.ts";
import { newestChange, newestFolderChange } from "../src/engine/newest.ts";
import { resolveOwnership } from "../src/engine/ownership.ts";
import { toStep } from "../src/engine/stepBridge.ts";
import { intoOf, trashEach, trashFailed, trashNote } from "../src/engine/trash.ts";
import { CommandFailed } from "../src/errors.ts";
import { freshOwnership, OWNERSHIP_MS } from "../src/plan/surveyed.ts";
import { lanesOf } from "../src/run/lanes.ts";
import { AppControl, type QuitOutcome, type Run } from "../src/system/AppControl.ts";
import { resolveBlocker } from "../src/workflows/blockers.ts";
import { at } from "./support/constants.ts";
import { exited } from "./support/outcomes.ts";
import { localPlaces, Places } from "../src/system/Places.ts";

interface Planned {
  readonly driver: string;
  readonly owner?: string;
  readonly target: string;
  readonly tool?: boolean;
}

const stepOf = (no: number, planned: Planned): Step => {
  const driver = DriverId.make(planned.driver);
  const owner = { driver, key: OwnerKey.make(planned.owner ?? planned.driver), label: "x" };
  const target = at(planned.target);
  const kind = ActionKind.make(planned.tool === true ? "Clean" : "Trash");
  const proposal: ActionProposal = {
    id: actionId(owner, kind, target),
    owner,
    kind,
    targets: [target],
    effect:
      planned.tool === true
        ? { _tag: "ToolCommand", argv: ["tool", "clean"], cwd: null }
        : { _tag: "Trash", paths: [target] },
    risk: "Low",
    regenerates: "Rebuilt",
    frees: { _tag: "Unknown" },
    facts: {},
    guards: [],
    consent: "Required",
    why: "w",
  };
  const made = toStep(proposal);
  if (made === null) throw new Error("no step");
  return { runId: RunId.make(1), no: StepNo.make(no), ...made, state: { _tag: "Proposed" } };
};

const numbers = (lanes: ReadonlyArray<ReadonlyArray<Step>>) =>
  lanes.map((lane) => lane.map((step) => step.no));

// A Trash over a set of paths that refuses some, as the tool says it.
const tools = (there: Set<string>, refuse: ReadonlyMap<string, string>) => ({
  exists: (path: AbsolutePath) => Effect.succeed(there.has(path)),
  move: (paths: ReadonlyArray<AbsolutePath>) => {
    const refused = paths.find((path) => refuse.has(path));
    if (refused !== undefined) {
      return Effect.fail(
        new CommandFailed({ command: "trash", message: `trash[1] # ${refuse.get(refused)}` }),
      );
    }
    for (const path of paths) there.delete(path);
    return Effect.succeed(paths.map((path) => ({ path, trashed: AbsolutePath.make(`/t${path}`) })));
  },
});

// lsof's answer.
// A double of quitting apps that records what it was asked.
const control = (quit: QuitOutcome, asked: Array<string>) =>
  Layer.succeed(AppControl, {
    quit: (bundleId) => Effect.sync(() => (asked.push(`quit ${bundleId}`), quit)),
    bundlePath: () => Effect.succeed(null),
    command: (bundleId) => Effect.sync(() => (asked.push(`command ${bundleId}`), quit)),
    shutdownSimulators: Effect.sync(() => void asked.push("shutdown")),
  });
const resolve = (id: string, quit: QuitOutcome, asked: Array<string>) =>
  Effect.runPromise(resolveBlocker(id).pipe(Effect.provide(control(quit, asked))));

// A machine that answers nothing.
const silent: Runner = () => Effect.succeed({ _tag: "Failed", message: "not scripted" });

// osascript as macOS answers it: the app is running while `answers` say so.
const scripted =
  (ran: Array<string>, answers: Array<string>): Run =>
  (argv) => {
    ran.push(argv.join(" "));
    const isAsking = argv.some((word) => word.includes("is running"));
    const said = isAsking ? (answers.shift() ?? "true") : "";
    return Effect.succeed({ _tag: "Exited", code: 0, stdout: `${said}\n`, stderr: "" });
  };

const quitting = (run: Run, withinMs: number) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* AppControl).quit("com.apple.dt.Xcode");
    }).pipe(Effect.provide(AppControl.live(run, { pollMs: 1, answerSeconds: 1, withinMs }))),
  );

// A quit that went, after which macOS knows no app of that id (it ran from a folder it does not
// keep): asking whether it runs fails -1728.
const forgotten: Run = (argv) =>
  Effect.succeed(
    argv.some((word) => word.includes("is running"))
      ? {
          _tag: "Exited",
          code: 1,
          stdout: "",
          stderr: "x: execution error: Can’t get application id (-1728)",
        }
      : { _tag: "Exited", code: 0, stdout: "\n", stderr: "" },
  );

// osascript failing the quit with AppleScript's error number, as macOS says it.
const failingQuit =
  (number: number, running: boolean): Run =>
  (argv) =>
    Effect.succeed(
      argv.some((word) => word.includes("is running"))
        ? { _tag: "Exited", code: 0, stdout: `${running}\n`, stderr: "" }
        : { _tag: "Exited", code: 1, stdout: "", stderr: `12:34: execution error: x (${number})` },
    );

describe("lanes", () => {
  test("one per driver, each in step order", () => {
    const steps = [
      stepOf(1, { driver: "xcode", target: "Library/Developer/Xcode/DerivedData/a" }),
      stepOf(2, { driver: "runtimes", target: ".nvm/versions/node/v20" }),
      stepOf(3, { driver: "xcode", target: "Library/Developer/Xcode/DerivedData/b" }),
      stepOf(4, { driver: "runtimes", target: ".nvm/versions/node/v22" }),
    ];
    assert.deepEqual(numbers(lanesOf(steps)), [
      [1, 3],
      [2, 4],
    ]);
  });

  test("drivers whose paths overlap share one lane: never two steps on one path at once", () => {
    const steps = [
      stepOf(1, { driver: "homebrew", target: "Library/Caches/Homebrew" }),
      stepOf(2, { driver: "packageManagers", target: ".npm/_cacache" }),
      stepOf(3, { driver: "appleData", target: "Library/Caches/Homebrew/downloads/x" }),
    ];
    assert.deepEqual(numbers(lanesOf(steps)), [[1, 3], [2]]);
  });

  test("an owner's tool command goes before its Trash, which then finds the rest gone", () => {
    const steps = [
      stepOf(1, { driver: "homebrew", target: "Library/Caches/Homebrew/downloads" }),
      stepOf(2, { driver: "homebrew", target: "Library/Caches/Homebrew", tool: true }),
      stepOf(3, { driver: "homebrew", owner: "services", target: "Library/Logs/Homebrew" }),
    ];
    assert.deepEqual(numbers(lanesOf(steps)), [[2, 1, 3]]);
  });
});

describe("the Trash", () => {
  test("trash -v says where each path went", () => {
    assert.deepEqual(intoOf('# Moved "/x/a b.zip" to "/Users/o/.Trash/a b 2.zip"\n'), [
      { path: "/x/a b.zip", trashed: "/Users/o/.Trash/a b 2.zip" },
    ]);
  });

  test("a path gone before it is moved is no failure; one refused keeps the others moving", async () => {
    const [a, b, c] = [at("a"), at("b"), at("c")];
    const there = new Set<string>([a, c]);
    const outcome = await Effect.runPromise(
      trashEach(tools(there, new Map([[c, "Operation not permitted"]])))([a, b, c]),
    );
    assert.deepEqual(outcome, {
      moved: [a],
      gone: [b],
      kept: [{ path: c, reason: "trash[1] # Operation not permitted" }],
      into: [{ path: a, trashed: `/t${a}` }],
    });
    assert.equal(trashNote(outcome), "1 already gone; 1 kept: trash[1] # Operation not permitted");
    assert.equal(trashFailed(outcome), false);
  });

  test("only when every path is refused has the step failed", () => {
    const kept = [{ path: at("a"), reason: "no" }];
    assert.equal(trashFailed({ moved: [], gone: [], kept, into: [] }), true);
    assert.equal(trashFailed({ moved: [], gone: [at("b")], kept, into: [] }), false);
    assert.equal(trashNote({ moved: [at("a")], gone: [], kept: [], into: [] }), null);
  });
});

describe("lsof's answers", () => {
  test("files it lists are open, whatever its exit code (+D exits 1 when not all are)", () => {
    assert.deepEqual(openFrom(exited("p50805\ncNotificationCenter\nftxt\nn/x/a.strings\n", 1)), [
      { path: "/x/a.strings", by: { command: "NotificationCenter", pid: 50805 } },
    ]);
  });

  test("a file macOS's own process holds open is skipped, naming it, never asked (G2)", () => {
    const open = [
      { path: AbsolutePath.make("/x/a"), by: { command: "NotificationCenter", pid: 5 } },
    ];
    const holders = [{ pid: 5, name: "NotificationCenter", blocker: null, macOs: true }];
    assert.deepEqual(openProbe(open, holders), {
      _tag: "Fail",
      reason: "open: /x/a (NotificationCenter pid 5) — macOS keeps it open (NotificationCenter)",
    });
  });

  test("a file an app holds open asks to quit that app", () => {
    const open = [{ path: AbsolutePath.make("/x/a"), by: { command: "Sketchbook", pid: 6 } }];
    const blocker = appBlocker("com.example.sketchbook", "Sketchbook");
    const holders = [{ pid: 6, name: "Sketchbook", blocker, macOs: false }];
    assert.deepEqual(openProbe(open, holders), {
      _tag: "Fail",
      reason: "open: /x/a (Sketchbook pid 6)",
      blocker,
    });
  });

  test("a path that is not there has nothing open: lsof is not even asked", async () => {
    const asked: Array<string> = [];
    const runner: Runner = (argv) => {
      asked.push(argv.join(" "));
      return Effect.succeed({ _tag: "TimedOut" });
    };
    const open = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* GuardProbes).openFiles([
          AbsolutePath.make("/nonexistent/mac-cleanup"),
        ]);
      }).pipe(
        Effect.provide(
          macGuardProbes(runner).pipe(
            Layer.provide(
              Layer.merge(
                AppInventory.fixed({ bundles: [], complete: true }),
                Places.local(AbsolutePath.make("/")),
              ),
            ),
          ),
        ),
      ),
    );
    assert.deepEqual([open, asked], [[], []]);
  });

  test("nothing listed: open nothing, unless it complained", () => {
    assert.deepEqual(openFrom(exited("", 1)), []);
    assert.deepEqual(openFrom(exited("", 0)), []);
    assert.equal(openFrom(exited("", 1, "lsof: WARNING: can't stat() /x/y")), null);
    assert.equal(openFrom({ _tag: "TimedOut" }), null);
  });
});

describe("when a tree last changed", () => {
  test("one too big to walk file by file is judged by its folders' times", async () => {
    const root = mkdtempSync(join(tmpdir(), "mac-cleanup-newest-"));
    try {
      for (const shard of ["00", "01", "02"]) {
        mkdirSync(join(root, shard));
        for (let index = 0; index < 20; index += 1) {
          writeFileSync(join(root, shard, `f${index}`), "x");
        }
        utimesSync(join(root, shard), 1_000, 1_000);
      }
      utimesSync(join(root, "02"), 5_000, 5_000);
      utimesSync(root, 2_000, 2_000);
      const path = AbsolutePath.make(root);
      const small = { entries: 10, depth: 8, timeMs: 5_000 };
      assert.equal(await Effect.runPromise(newestChange(localPlaces(path), path, small)), null);
      assert.equal(
        await Effect.runPromise(
          newestFolderChange(localPlaces(path), path, { ...small, entries: 100 }),
        ),
        5_000,
      );
      // Beyond even that bound it cannot tell.
      assert.equal(
        await Effect.runPromise(newestFolderChange(localPlaces(path), path, small)),
        null,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a path that is not there has nothing that changed", async () => {
    const newest = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* GuardProbes).newestChange(
          AbsolutePath.make("/nonexistent/mac-cleanup"),
        );
      }).pipe(
        Effect.provide(
          macGuardProbes(silent).pipe(
            Layer.provide(
              Layer.merge(
                AppInventory.fixed({ bundles: [], complete: true }),
                Places.local(AbsolutePath.make("/")),
              ),
            ),
          ),
        ),
      ),
    );
    assert.equal(newest, 0);
  });
});

describe("who owns what, for verifying", () => {
  test("is discovered once a minute, not once a step", async () => {
    let discovered = 0;
    const discover = () => {
      discovered += 1;
      return resolveOwnership([], []);
    };
    const ownership = freshOwnership(() => Effect.sync(discover));
    const all = { _tag: "All" } as const;
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* ownership(all);
        yield* ownership(all);
        yield* TestClock.adjust(OWNERSHIP_MS - 1);
        yield* ownership(all);
        assert.equal(discovered, 1);
        yield* TestClock.adjust(1);
        yield* ownership(all);
        assert.equal(discovered, 2);
      }).pipe(Effect.provide(TestClock.layer())),
    );
  });
});

describe("dealing with a blocker", () => {
  test("an app is quit; one still running (a save dialog) is said so", async () => {
    const asked: Array<string> = [];
    const quit = await resolve("app:com.apple.dt.Xcode", { _tag: "Quit" }, asked);
    assert.deepEqual([quit.resolved, asked], [true, ["quit com.apple.dt.Xcode"]]);
    const still = await resolve("app:com.openai.chat", { _tag: "StillRunning" }, asked);
    assert.equal(still.resolved, false);
    assert.match(still.message, /still running/);
  });

  test("simulators are shut down; a plain process is the owner's to end", async () => {
    const asked: Array<string> = [];
    assert.equal((await resolve("simulators", { _tag: "Quit" }, asked)).resolved, true);
    const process = await resolve("process:xcodebuild", { _tag: "Quit" }, asked);
    assert.equal(process.resolved, false);
    assert.deepEqual(asked, ["shutdown"]);
  });

  test("on macOS: asked through its Quit, then waited for, never forced", async () => {
    const ran: Array<string> = [];
    const outcome = await quitting(scripted(ran, ["true", "true", "false"]), 50);
    assert.deepEqual(outcome, { _tag: "Quit" });
    assert.ok(ran[0]?.includes("tell application id (item 1 of argv) to quit"));
    assert.ok(ran.every((line) => line.startsWith("/usr/bin/osascript")));
    assert.ok(ran.every((line) => !/kill|force/i.test(line)));
  });

  test("on macOS: an app that does not go within the wait is still running", async () => {
    const outcome = await quitting(scripted([], []), 3);
    assert.deepEqual(outcome, { _tag: "StillRunning" });
  });

  test("on macOS: no answer is a question it asks the owner; -1743 is Automation; gone is gone", async () => {
    assert.deepEqual(await quitting(failingQuit(-1712, true), 3), { _tag: "Asking" });
    assert.deepEqual(await quitting(failingQuit(-1743, true), 3), { _tag: "NotPermitted" });
    assert.deepEqual(await quitting(failingQuit(-128, true), 3), {
      _tag: "Refused",
      message: "it cancelled quitting",
    });
    assert.deepEqual(await quitting(failingQuit(-1728, false), 3), { _tag: "Quit" });
    // Quit, and macOS knows no app of that id any more (-1728 asking whether it runs): gone.
    assert.deepEqual(await quitting(forgotten, 3), { _tag: "Quit" });
  });

  test("each outcome says what the owner can do", async () => {
    const asked: Array<string> = [];
    const asking = await resolve("app:com.example.Docs", { _tag: "Asking" }, asked);
    assert.match(asking.message, /asking you something .*answer it in com\.example\.Docs/);
    const denied = await resolve("app:com.example.Docs", { _tag: "NotPermitted" }, asked);
    assert.match(denied.message, /Privacy & Security › Automation/);
  });
});
