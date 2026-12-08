// The Disk panel's bottom bar is the one place for the primary action (owner decision
// 2026-12-06): what it says and offers is a pure function of the panel's state and of what the
// annex over it shows, in every state; no other part of the panel draws a primary button, and the
// annex's only control is an app row's own Close.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { type Annex, annexOf, NO_ANNEX } from "../plugin/src/gui/disk/annexModel.ts";
import type { ChosenAction } from "../plugin/src/gui/disk/cleanModel.ts";
import {
  type Bar,
  type BarButton,
  barOf,
  type DockState,
} from "../plugin/src/gui/disk/dockBarModel.ts";
import {
  type AppEntry,
  type AppStatus,
  type AskEntry,
  gateOf,
  OPEN,
  type Pending,
  WORKING,
} from "../plugin/src/gui/disk/gateModel.ts";
import type { RunBar } from "../plugin/src/gui/disk/runBarModel.ts";
import type { BottomBar } from "../plugin/src/gui/disk/tree/figures.ts";
import type { Ask, AskApp, AskOption } from "../plugin/src/rpc.ts";

const GB = 1e9;

const chosen = (id: string, frees: number): ChosenAction => ({
  id,
  label: id,
  category: "Apps",
  frees,
  known: true,
  destructive: false,
});

const app = (bundleId: string, name: string, note: string | null = null): AskApp => ({
  bundleId,
  name,
  bundle: `/Applications/${name}.app`,
  note,
});

const DOCKER = app("com.docker.docker", "Docker Desktop", "containers stop");
const FIGMA = app("com.figma.Desktop", "Figma");
const XCODE = app("com.apple.dt.Xcode", "Xcode");

const option = (id: string, effect: AskOption["effect"], primary = false): AskOption => ({
  id,
  label: id === "resolve" ? "Close them" : id,
  effect,
  primary,
});

const appsAsk = (apps: ReadonlyArray<AskApp>, steps: ReadonlyArray<string>): Ask => ({
  id: `blocker:apps:${apps.map((one) => one.bundleId).join(",")}`,
  run: null,
  driver: "apps",
  driverLabel: "Apps",
  kind: "Blocker",
  title: `${apps.length} apps are running`,
  detail: "Close them",
  steps: [...steps],
  options: [option("resolve", "Resolve", true), option("retry", "Retry"), option("skip", "Skip")],
  apps: [...apps],
});

// The chosen actions: docker's 4 GB, figma's 1 GB, xcode's 2 GB, and 3 GB no app holds.
const CHOSEN = [chosen("d", 4 * GB), chosen("f", GB), chosen("x", 2 * GB), chosen("free", 3 * GB)];

const STEPS: Record<string, string> = {
  [DOCKER.bundleId]: "d",
  [FIGMA.bundleId]: "f",
  [XCODE.bundleId]: "x",
};

// Clean's gate with these apps where they are; those Closed are no longer named by the ask.
const gate = (statuses: ReadonlyArray<readonly [AskApp, AppStatus]>, hold = false): Pending => {
  const open = statuses.filter(([, status]) => status !== "Closed").map(([one]) => one);
  const asks: ReadonlyArray<AskEntry> =
    open.length === 0
      ? []
      : [
          {
            ask: appsAsk(
              open,
              open.map((one) => STEPS[one.bundleId] ?? ""),
            ),
            phase: OPEN,
          },
        ];
  const apps: ReadonlyArray<AppEntry> = statuses.map(([one, status]) => ({
    app: one,
    status,
    message: null,
  }));
  return { ...gateOf(1, CHOSEN, []), asks, apps, hold };
};

const gateAnnex = (pending: Pending): Annex =>
  annexOf({ refusal: null, pending, asks: pending.asks });

const selection = (more: Partial<BottomBar> = {}): BottomBar => ({
  hint: "4 items in 1 category",
  button: "Clean 10.0 GB of 30.0 GB",
  enabled: true,
  picked: true,
  forGood: 0,
  ...more,
});

const READY: DockState = { _tag: "Ready", bar: selection(), measuring: false, preparing: false };

const blocker: Ask = {
  id: "blocker:xcode:simulators",
  run: null,
  driver: "xcode",
  driverLabel: "Xcode",
  kind: "Blocker",
  title: "A simulator is booted",
  detail: "1 item waits for it",
  steps: ["x"],
  options: [
    { id: "resolve", label: "Shut down simulators", effect: "Resolve", primary: true },
    option("retry", "Retry"),
    option("skip", "Skip"),
  ],
};

const confirm: Ask = {
  ...blocker,
  id: "gui:confirm",
  kind: "Confirm",
  title: "Removes permanently · 1 item · 2.0 GB",
  options: [
    { id: "safe", label: "Clean only the safe ones · ~8.0 GB", effect: "Skip" },
    { id: "cancel", label: "Cancel", effect: "Cancel" },
    { id: "confirm", label: "I confirm", effect: "Confirm", primary: true },
  ],
};

const askAnnex = (ask: Ask, working = false, more = 0): Annex => ({
  _tag: "Ask",
  entry: { ask, phase: working ? WORKING : OPEN },
  more,
});

const TRASH = {
  line: "This cleanup put 3 items (12.0 MB) in the Trash.",
  button: "Empty 3 items from the Trash",
  confirm: "Delete the 3 items (12.0 MB) this cleanup put in the Trash, and nothing else in it?",
};

const DONE_TRASH: DockState = {
  _tag: "Run",
  run: { _tag: "Done", freed: 2 * GB, words: "2 of 2 done", putOff: 0, trash: TRASH },
};

const run = (tag: RunBar["_tag"]): RunBar => {
  if (tag === "Running") return { _tag: tag, freed: GB, active: ["Xcode"], words: "1 of 2 done" };
  if (tag === "Paused") return { _tag: tag, freed: GB, words: "1 of 2 done" };
  if (tag === "Acting") return { _tag: tag, control: "Stop", freed: GB, words: "1 of 2 done" };
  if (tag === "Done") {
    return { _tag: tag, freed: 2 * GB, words: "2 of 2 done", putOff: 0, trash: null };
  }
  if (tag === "Failed") return { _tag: tag, message: "the run is gone" };
  return { _tag: "Starting" };
};

// What the bar offers, as a row of the state → action table.
const row = (bar: Bar) => ({
  text: bar.text,
  primary: bar.primary === null ? null : primaryOf(bar.primary),
  secondary: bar.secondary.map((one) => one.label),
});

const primaryOf = (button: BarButton) =>
  `${button.label}${button.enabled ? "" : " (off)"}${button.busy ? " (busy)" : ""}`;

const table = (dock: DockState, annex: Annex = NO_ANNEX) => row(barOf(dock, annex));

// Every state the panel has, each with every annex it can show.
const STATES: ReadonlyArray<readonly [string, DockState]> = [
  ["reading", { _tag: "Reading" }],
  ["measuring", { _tag: "Measuring" }],
  ["unmeasured", { _tag: "Unmeasured" }],
  ["refused", { _tag: "Refused", measuring: false, picked: true }],
  ["refused while measuring", { _tag: "Refused", measuring: true, picked: false }],
  ["items failed", { _tag: "ItemsFailed", message: "timed out" }],
  ["ready", READY],
  ["ready, nothing picked", { ...READY, bar: selection({ enabled: false, picked: false }) }],
  ["ready, preparing", { ...READY, preparing: true }],
  ["ready, measuring", { ...READY, measuring: true }],
  ...(["Starting", "Running", "Paused", "Acting", "Done", "Failed"] as const).map(
    (tag) => [`run ${tag}`, { _tag: "Run", run: run(tag) }] as const,
  ),
  ["run done, items in the Trash", DONE_TRASH],
  ["run done, emptying the Trash", { ...DONE_TRASH, emptying: true }],
];

const ANNEXES: ReadonlyArray<readonly [string, Annex]> = [
  ["none", NO_ANNEX],
  ["refusal", { _tag: "Refused", why: "config.json changed since measurement 1 was taken" }],
  [
    "apps to close",
    gateAnnex(
      gate([
        [DOCKER, "Open"],
        [FIGMA, "Open"],
        [XCODE, "Open"],
      ]),
    ),
  ],
  [
    "apps closing",
    gateAnnex(
      gate([
        [DOCKER, "Closing"],
        [FIGMA, "Closed"],
        [XCODE, "Open"],
      ]),
    ),
  ],
  [
    "apps mixed",
    gateAnnex(
      gate([
        [DOCKER, "Closed"],
        [FIGMA, "Asking"],
        [XCODE, "Open"],
      ]),
    ),
  ],
  [
    "apps that did not close",
    gateAnnex(
      gate([
        [DOCKER, "Closed"],
        [FIGMA, "Asking"],
        [XCODE, "NotPermitted"],
      ]),
    ),
  ],
  [
    "apps closed from rows",
    gateAnnex(
      gate(
        [
          [DOCKER, "Closed"],
          [FIGMA, "Closed"],
        ],
        true,
      ),
    ),
  ],
  ["blocker", askAnnex(blocker)],
  ["blocker answering", askAnnex(blocker, true)],
  ["confirm", askAnnex(confirm)],
  ["a run's ask", askAnnex({ ...blocker, run: "r1" })],
  ["empty the Trash", { _tag: "EmptyTrash", words: TRASH.confirm }],
];

describe("the bottom bar: a pure function of the state and the annex", () => {
  test("in every state with every annex: at most one primary, last; nothing else looks primary", () => {
    for (const [state, dock] of STATES) {
      for (const [shown, annex] of ANNEXES) {
        const bar = barOf(dock, annex);
        const said = `${state} with ${shown}`;
        assert.deepEqual(barOf(dock, annex), bar, `${said}: the same inputs, the same bar`);
        assert.ok(
          bar.secondary.every((one) => one.look !== "contrast" && one.look !== "danger"),
          `${said}: only the primary looks primary`,
        );
        if (bar.primary !== null) {
          assert.ok(["contrast", "danger"].includes(bar.primary.look), said);
        }
        assert.notEqual(bar.text, "", `${said}: the bar always says something`);
      }
    }
  });

  test("the state → action table, before a run", () => {
    assert.deepEqual(table({ _tag: "Reading" }), {
      text: "Reading the stored measurement…",
      primary: "Clean (off)",
      secondary: [],
    });
    assert.deepEqual(table({ _tag: "Unmeasured" }).primary, "Clean (off)");
    assert.deepEqual(table(READY), {
      text: "4 items in 1 category",
      primary: "Clean 10.0 GB of 30.0 GB",
      secondary: ["Clear"],
    });
    assert.equal(
      table({ ...READY, preparing: true }).primary,
      "Clean 10.0 GB of 30.0 GB (off) (busy)",
    );
    assert.equal(table({ ...READY, measuring: true }).primary, "Clean 10.0 GB of 30.0 GB (off)");
    assert.deepEqual(table({ _tag: "Refused", measuring: false, picked: true }, ANNEXES[1]![1]), {
      text: "No cleanup can start from this measurement",
      primary: "Measure again",
      secondary: ["Clear"],
    });
    assert.equal(
      table({ _tag: "Refused", measuring: true, picked: false }).primary,
      "Measure again (off)",
    );
    assert.deepEqual(table({ _tag: "ItemsFailed", message: "timed out" }), {
      text: "What was measured could not be read: timed out",
      primary: "Try again",
      secondary: [],
    });
    assert.equal(barOf(READY, NO_ANNEX).warn, null);
    assert.equal(barOf({ ...READY, bar: selection({ forGood: 2 }) }, NO_ANNEX).warn, "2 for good");
  });

  test("apps to close: Close N apps and clean, or clean without them, or cancel", () => {
    const all = gate([
      [DOCKER, "Open"],
      [FIGMA, "Open"],
      [XCODE, "Open"],
    ]);
    assert.deepEqual(row(barOf(READY, gateAnnex(all))), {
      text: "Waiting for your answer · 4 items in 1 category",
      primary: "Close 3 apps and clean · 10.0 GB",
      secondary: ["Cancel", "Clean without them · 3.0 GB"],
    });
  });

  test("closing: the bar says so at once and waits; one app's row closing does the same", () => {
    const closing = gate([
      [DOCKER, "Closing"],
      [FIGMA, "Open"],
      [XCODE, "Open"],
    ]);
    assert.deepEqual(row(barOf(READY, gateAnnex(closing))), {
      text: "Closing 1 app…",
      primary: "Close 3 apps and clean (off) (busy)",
      secondary: ["Cancel"],
    });
  });

  test("an app closed from its row: one fewer to close, and the size of what is left without", () => {
    const one = gate(
      [
        [DOCKER, "Closed"],
        [FIGMA, "Open"],
        [XCODE, "Open"],
      ],
      true,
    );
    assert.deepEqual(row(barOf(READY, gateAnnex(one))), {
      text: "Waiting for your answer · 4 items in 1 category",
      primary: "Close 2 apps and clean · 10.0 GB",
      secondary: ["Cancel", "Clean without them · 7.0 GB"],
    });
  });

  test("every app closed from its row: Clean, with everything; nothing starts by itself", () => {
    const rows = gate(
      [
        [DOCKER, "Closed"],
        [FIGMA, "Closed"],
        [XCODE, "Closed"],
      ],
      true,
    );
    assert.deepEqual(row(barOf(READY, gateAnnex(rows))), {
      text: "Every app is closed",
      primary: "Clean · 10.0 GB",
      secondary: ["Cancel"],
    });
  });

  test("some did not close: clean without them, by name, or try again", () => {
    const failed = gate([
      [DOCKER, "Closed"],
      [FIGMA, "Asking"],
      [XCODE, "NotPermitted"],
    ]);
    assert.deepEqual(row(barOf(READY, gateAnnex(failed))), {
      text: "Figma and Xcode did not close",
      primary: "Clean without Figma, Xcode · 7.0 GB",
      secondary: ["Cancel", "Try again"],
    });
    // Nothing would be cleaned without them: Try again is the primary, no Clean without.
    const only = { ...gate([[FIGMA, "Asking"]]), chosen: [chosen("f", GB)] };
    assert.deepEqual(row(barOf(READY, gateAnnex(only))), {
      text: "Figma did not close",
      primary: "Try again",
      secondary: ["Cancel"],
    });
    const untried = { ...gate([[FIGMA, "Open"]]), chosen: [chosen("f", GB)] };
    assert.deepEqual(row(barOf(READY, gateAnnex(untried))).secondary, ["Cancel"]);
    // One that did not close and one not asked yet: both are asked (again) with Close.
    const mixed = gate([
      [DOCKER, "Closed"],
      [FIGMA, "Asking"],
      [XCODE, "Open"],
    ]);
    assert.equal(barOf(READY, gateAnnex(mixed)).primary?.label, "Close 2 apps and clean · 10.0 GB");
  });
});

describe("the bottom bar answers the annex's ask", () => {
  test("another ask: its primary option is the bar's primary; Clean's own asks can be left", () => {
    assert.deepEqual(row(barOf(READY, askAnnex(blocker))), {
      text: "Waiting for your answer · 4 items in 1 category",
      primary: "Shut down simulators",
      secondary: ["Cancel", "retry", "skip"],
    });
    assert.deepEqual(row(barOf(READY, askAnnex(blocker, true))), {
      text: "Waiting for your answer · 4 items in 1 category",
      primary: "Shut down simulators (off) (busy)",
      secondary: ["Cancel", "retry", "skip"],
    });
    assert.deepEqual(row(barOf(READY, askAnnex(confirm))), {
      text: "Waiting for your answer · 4 items in 1 category",
      primary: "I confirm",
      secondary: ["Clean only the safe ones · ~8.0 GB", "Cancel"],
    });
    assert.ok(
      barOf(READY, askAnnex(confirm)).secondary.some(
        (one) => one.label === "Cancel" && one.look === "ghost",
      ),
      "Cancel recedes",
    );
    assert.deepEqual(row(barOf(READY, askAnnex({ ...blocker, run: "r1" }))).secondary, [
      "retry",
      "skip",
    ]);
  });

  test("the state → action table while a run is shown", () => {
    const runTable = (tag: RunBar["_tag"], annex: Annex = NO_ANNEX) =>
      table({ _tag: "Run", run: run(tag) }, annex);
    assert.deepEqual(runTable("Starting"), {
      text: "Starting the cleanup…",
      primary: null,
      secondary: [],
    });
    assert.deepEqual(runTable("Running"), {
      text: "Cleaning · freed 1.0 GB · Xcode",
      primary: null,
      secondary: ["Pause", "Stop"],
    });
    assert.deepEqual(runTable("Paused").secondary, ["Resume", "Stop"]);
    // Stop pressed: the controls stay, off, so nothing moves until the server part answers.
    assert.deepEqual(
      barOf({ _tag: "Run", run: run("Acting") }, NO_ANNEX).secondary.map((one) => [
        one.label,
        one.enabled,
        one.busy,
      ]),
      [
        ["Pause", false, false],
        ["Stop", false, true],
      ],
    );
    assert.deepEqual(runTable("Done"), {
      text: "Freed 2.0 GB",
      primary: "Close",
      secondary: ["Measure now"],
    });
    assert.deepEqual(runTable("Failed"), {
      text: "The cleanup stopped",
      primary: "Close",
      secondary: [],
    });
    // A run's ask: answered from the bar; Pause and Stop stay, as icons.
    const asked = barOf({ _tag: "Run", run: run("Running") }, askAnnex({ ...blocker, run: "r1" }));
    assert.deepEqual(row(asked), {
      text: "Cleaning · freed 1.0 GB · Xcode",
      primary: "Shut down simulators",
      secondary: ["retry", "skip", "Pause", "Stop"],
    });
    assert.deepEqual(
      asked.secondary.filter((one) => one.iconOnly).map((one) => one.label),
      ["Pause", "Stop"],
    );
  });
});

describe("the annex", () => {
  test("the apps ask lists every app named since Clean; the refusal says why; else one ask", () => {
    const pending = gate([
      [DOCKER, "Closed"],
      [FIGMA, "Open"],
    ]);
    const shown = gateAnnex(pending);
    assert.equal(shown._tag, "Apps");
    if (shown._tag !== "Apps") return;
    assert.deepEqual(
      shown.apps.map((entry) => [entry.app.name, entry.status]),
      [
        ["Docker Desktop", "Closed"],
        ["Figma", "Open"],
      ],
    );
    assert.equal(shown.rowClose, true);
    assert.deepEqual([shown.frees, shown.freesWithout], [10 * GB, 9 * GB]);
    assert.deepEqual(annexOf({ refusal: "stale", pending: null, asks: [] }), {
      _tag: "Refused",
      why: "stale",
    });
    assert.deepEqual(annexOf({ refusal: null, pending: null, asks: [] }), NO_ANNEX);
  });

  test("a run's apps ask lists its apps; it is answered from the bar, rows have no Close", () => {
    const asked = { ...appsAsk([DOCKER], ["s1"]), run: "r1" };
    const shown = annexOf({ refusal: null, pending: null, asks: [{ ask: asked, phase: WORKING }] });
    assert.equal(shown._tag, "Apps");
    if (shown._tag !== "Apps") return;
    assert.equal(shown.rowClose, false);
    assert.deepEqual(
      shown.apps.map((entry) => entry.status),
      ["Closing"],
    );
  });

  test("asks after the shown one are counted, answered in turn", () => {
    const pending = { ...gate([[FIGMA, "Open"]]) };
    const both = [...pending.asks, { ask: confirm, phase: OPEN }];
    const shown = annexOf({ refusal: null, pending, asks: both });
    assert.equal(shown._tag === "Apps" ? shown.more : -1, 1);
  });
});
