// Opening the plugin's views runs nothing heavy: the window's measurement
// (the Disk panel and the titlebar pill) reads the stored one, the job and
// when the database changed, and starts a measurement only on the owner's
// click or command, once per click; the settings page shows the folders and
// apps the server part remembers and lists them again only when asked.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { createLists, type Rpc } from "../plugin/src/gui/appsState.ts";
import { createMeasure } from "../plugin/src/gui/measureState.ts";
import type { JobView, MeasureJobState } from "../plugin/src/rpc.ts";

const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });

// An RPC client that answers every method it is given, and records each call.
const recording = (answers: Record<string, unknown>) => {
  const calls: Array<string> = [];
  const methods = Object.fromEntries(
    Object.entries(answers).map(([name, answer]) => [
      name,
      (_input: unknown) => {
        calls.push(name);
        return Promise.resolve(answer);
      },
    ]),
  );
  return { calls, methods };
};

const running: MeasureJobState = {
  _tag: "Running",
  startedAt: 0,
  phases: [],
  expectedMs: 90_000,
};

const measureAnswers = {
  measure: null,
  measureJob: { _tag: "Idle" },
  changed: { at: 1, configAt: 1 },
  measureStart: running,
};

type Client = Parameters<typeof createMeasure>[0];

const clientOf = (methods: Record<string, unknown>) => ({ rpc: () => methods });

describe("the window's measurement", () => {
  test("opening reads the stored measurement and the job; it never measures", async () => {
    const rpc = recording(measureAnswers);
    const measure = createMeasure(clientOf(rpc.methods) as unknown as Client);
    await settle();
    measure.stop();
    assert.ok(rpc.calls.includes("measure"));
    assert.ok(!rpc.calls.includes("measureStart"));
  });

  test("a click starts exactly one measurement", async () => {
    const rpc = recording(measureAnswers);
    const measure = createMeasure(clientOf(rpc.methods) as unknown as Client);
    measure.measureNow();
    await settle();
    measure.stop();
    assert.equal(rpc.calls.filter((call) => call === "measureStart").length, 1);
  });
});

const done = (value: unknown): JobView => ({ _tag: "Done", id: "job_1", at: 0, value });

describe("the settings page's folders and apps", () => {
  const listAnswers = {
    remembered: { candidates: null, apps: null },
    discover: done({ candidates: [], cached: false }),
    apps: done({ apps: [], cached: false }),
  };

  test("show what is remembered and list nothing until asked", async () => {
    const rpc = recording(listAnswers);
    const lists = createLists(rpc.methods as unknown as Rpc);
    await lists.loadRemembered();
    assert.deepEqual(rpc.calls, ["remembered"]);
    assert.equal(lists.folders()._tag, "Unknown");
    assert.equal(lists.installed()._tag, "Unknown");
  });

  test("a click lists them once", async () => {
    const rpc = recording(listAnswers);
    const lists = createLists(rpc.methods as unknown as Rpc);
    await lists.loadApps();
    await lists.loadCandidates();
    assert.deepEqual(rpc.calls, ["apps", "discover"]);
    assert.deepEqual(lists.apps(), []);
    assert.equal(lists.installed()._tag, "Ready");
  });
});
