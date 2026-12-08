// The asks: what each option does (answered here or
// by the server part), the gate before a run (what is in the way, what
// removes for good) and the asks the window makes itself for a server part
// that does not ask (Resume a stopped run, clean what a waiting run ticked).
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { actionOf, askMeta, followedOf, runAsksOf } from "../plugin/src/gui/disk/askModel.ts";
import type { Ask, AskOption } from "../plugin/src/rpc.ts";
import type { ChosenAction } from "../plugin/src/gui/disk/cleanModel.ts";
import {
  afterPreflight,
  answerLocally,
  asksOf,
  CONFIRM_ASK,
  gateOf,
  nextOf,
  withPhase,
  WORKING,
} from "../plugin/src/gui/disk/gateModel.ts";
import { GB } from "../src/text/bytes.ts";
import { runView, stepView } from "./support/views.ts";

// The value, failing the test when there is none.
const present = <T>(value: T | null | undefined): T => {
  assert.ok(value !== null && value !== undefined);
  return value;
};

const option = (id: string, effect: AskOption["effect"], primary?: boolean): AskOption =>
  primary === undefined ? { id, label: id, effect } : { id, label: id, effect, primary };

const ask = (id: string, extra: Partial<Ask> = {}): Ask => ({
  id,
  run: null,
  driver: "xcode",
  driverLabel: "Xcode",
  kind: "Blocker",
  title: `${id} is running`,
  detail: null,
  steps: ["a"],
  options: [option("quit", "Resolve", true), option("skip", "Skip")],
  ...extra,
});

describe("the asks box", () => {
  test("whose it is and how many items", () => {
    assert.equal(askMeta(ask("A", { steps: ["a", "b", "c"] })), "Xcode · 3 items");
    assert.equal(askMeta(ask("A", { driver: null, driverLabel: null, steps: [] })), "");
  });

  test("before the run: Skip, Confirm and Cancel are answered here, the rest by the server part", () => {
    const before = ask("A");
    assert.equal(actionOf(before, option("skip", "Skip"))._tag, "Local");
    assert.equal(actionOf(before, option("ok", "Confirm"))._tag, "Local");
    assert.equal(actionOf(before, option("no", "Cancel"))._tag, "Local");
    assert.deepEqual(actionOf(before, option("quit", "Resolve")), {
      _tag: "Answer",
      run: null,
      ask: "A",
      option: "quit",
    });
  });

  test("before the run, Try again asks the preflight again: nothing goes to answer", () => {
    const before = ask("A", { options: [option("retry", "Retry", true), option("skip", "Skip")] });
    assert.deepEqual(actionOf(before, option("retry", "Retry")), { _tag: "Recheck", ask: before });
  });

  test("a run's ask is the server part's to answer, whatever the option", () => {
    const during = ask("A", { run: "r7" });
    for (const effect of ["Resolve", "Skip", "Confirm", "Retry", "Cancel"] as const) {
      assert.deepEqual(actionOf(during, option("o", effect)), {
        _tag: "Answer",
        run: "r7",
        ask: "A",
        option: "o",
      });
    }
  });
});

const chosen = (id: string, destructive = false): ChosenAction => ({
  id,
  label: id,
  category: "DevTools",
  frees: GB,
  known: true,
  destructive,
});

describe("the gate before a run", () => {
  const picked = [chosen("a"), chosen("b"), chosen("c"), chosen("d", true)];

  test("asks of what is chosen show, what is in the way first, the window's confirm last", () => {
    const pending = gateOf(4, picked, [
      ask("Slack", { steps: ["zz"] }),
      ask("Xcode", { steps: ["a", "b"] }),
    ]);
    assert.deepEqual(
      asksOf(pending).map((entry) => entry.ask.id),
      ["Xcode", CONFIRM_ASK],
    );
    assert.equal(nextOf(pending), "Ask");
  });

  test("the confirm: what removes for good, with Clean only the safe ones and I confirm", () => {
    const own = asksOf(gateOf(4, picked, [])).at(-1)?.ask;
    assert.equal(own?.kind, "Confirm");
    assert.deepEqual(own?.steps, ["d"]);
    assert.deepEqual(
      own?.options.map((one) => [one.effect, one.primary === true]),
      [
        ["Skip", false],
        ["Cancel", false],
        ["Confirm", true],
      ],
    );
    const onlyDestructive = asksOf(gateOf(4, [chosen("d", true)], [])).at(-1)?.ask;
    assert.equal(
      onlyDestructive?.options.some((one) => one.effect === "Skip"),
      false,
    );
  });

  test("the server part's own confirm replaces the window's", () => {
    const pending = gateOf(4, picked, [ask("server", { kind: "Confirm", steps: ["d"] })]);
    assert.deepEqual(
      asksOf(pending).map((entry) => entry.ask.id),
      ["server"],
    );
  });

  test("Skip leaves its items out (and asks of nothing left); Confirm runs all; Cancel ends it", () => {
    const pending = gateOf(4, picked, [
      ask("Xcode", { steps: ["a", "b"] }),
      ask("Other", { steps: ["b"] }),
    ]);
    const skipped = present(answerLocally(pending, ask("Xcode", { steps: ["a", "b"] }), "Skip"));
    assert.deepEqual(
      skipped?.chosen.map((one) => one.id),
      ["c", "d"],
    );
    assert.deepEqual(skipped?.asks, []);
    const confirm = present(asksOf(skipped).at(-1)).ask;
    const confirmed = present(answerLocally(skipped, confirm, "Confirm"));
    assert.equal(confirmed?.confirmed, true);
    assert.equal(nextOf(confirmed), "Run");
    const safeOnly = present(answerLocally(skipped, confirm, "Skip"));
    assert.deepEqual(
      safeOnly?.chosen.map((one) => one.id),
      ["c"],
    );
    assert.equal(nextOf(safeOnly), "Run");
    assert.equal(answerLocally(pending, confirm, "Cancel"), null);
    assert.equal(nextOf(gateOf(4, [], [])), "Nothing");
  });

  test("tried again: gone, the cleaning can start; still there, it says so", () => {
    const pending = gateOf(4, [chosen("a")], [ask("Busy", { steps: ["a"] })]);
    const trying = withPhase(pending, "Busy", WORKING);
    assert.equal(nextOf(afterPreflight(trying, [])), "Run");
    const still = afterPreflight(trying, [ask("Busy", { steps: ["a"] })]);
    assert.equal(nextOf(still), "Ask");
    assert.equal(still.asks[0]?.phase._tag, "Failed");
  });

  test("cleared and asked again: gone, it leaves; still there, it says so", () => {
    const pending = gateOf(4, picked, [
      ask("Xcode", { steps: ["a"] }),
      ask("Docker", { steps: ["c"] }),
    ]);
    const working = withPhase(pending, "Xcode", WORKING);
    const gone = afterPreflight(working, [ask("Docker", { steps: ["c"] })]);
    assert.deepEqual(
      gone.asks.map((entry) => [entry.ask.id, entry.phase._tag]),
      [["Docker", "Open"]],
    );
    const still = afterPreflight(working, [ask("Xcode", { steps: ["a"] })]);
    assert.deepEqual(still.asks[0]?.phase, {
      _tag: "Failed",
      message: "Still so: Xcode is running.",
    });
  });
});

describe("a run's asks", () => {
  test("the server part's listed asks first, then the run view's; the window makes none", () => {
    const listed = [ask("listed", { run: "r7" })];
    const inView = {
      ...ask("in-view", { run: "r7" }),
      driver: "xcode",
      driverLabel: "Xcode",
      detail: "",
      options: [{ id: "skip", label: "Skip", effect: "Skip" as const, primary: false }],
    };
    const own = runView([], "Running", { asks: [inView] });
    assert.deepEqual(
      runAsksOf(own, listed).map((one) => one.id),
      ["listed"],
    );
    assert.deepEqual(
      runAsksOf(own, null).map((one) => one.id),
      ["in-view"],
    );
    assert.deepEqual(runAsksOf(null, listed), []);
    // A stopped or waiting run asks only what the server part says.
    const stopped = runView([stepView("a", "Done"), stepView("b", "Pending")], "Interrupted");
    assert.deepEqual(runAsksOf(stopped, null), []);
    assert.deepEqual(runAsksOf(runView([stepView("a", "Proposed")], "AwaitingConsent"), null), []);
  });

  test("a run's ask is answered by the server part", () => {
    const inRun = ask("in-run", { run: "r7" });
    assert.deepEqual(actionOf(inRun, present(inRun.options[0])), {
      _tag: "Answer",
      run: "r7",
      ask: "in-run",
      option: present(inRun.options[0]).id,
    });
  });

  test("a followed run's steps: all but those waiting or left out", () => {
    const steps = [
      stepView("a", "Done"),
      stepView("b", "Proposed"),
      stepView("c", "Withdrawn"),
      stepView("d", "Pending"),
    ];
    assert.deepEqual(followedOf(runView(steps)), ["a", "d"]);
  });
});
