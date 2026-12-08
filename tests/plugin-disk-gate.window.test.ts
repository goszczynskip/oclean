// Clean's gate before a run (owner report 2026-12-05: the owner agreed to quit apps, apps were
// asked to quit, and only then was the run refused): a measurement no run may start from is said
// where Clean is and nothing is asked, closed or started; a preflight that fails is said, never
// taken for "nothing in the way"; what the host is in the way of leaves the choice with why; the
// one ask for every app keeps a row per app, each saying how closing it went; a row's Close holds
// the cleaning until the bar's Clean (owner decision 2026-12-06). Driven through
// createGate on Solid's browser build.
import assert from "node:assert/strict";
import { createRoot } from "solid-js";
import { describe, test } from "vitest";
import { type AsksRpc, createGate, type GatePorts } from "../plugin/src/gui/disk/askState.ts";
import type { ChosenAction } from "../plugin/src/gui/disk/cleanModel.ts";
import type { AppOutcome, Ask, JobView } from "../plugin/src/rpc.ts";

const chosen = (id: string): ChosenAction => ({
  id,
  label: id,
  category: "Apps",
  frees: 1,
  known: true,
  destructive: false,
});

const nameOf = (id: string) => (id === "com.docker.docker" ? "Docker Desktop" : "Paintbox");

const appsAsk = (ids: ReadonlyArray<string>, steps: ReadonlyArray<string>): Ask => ({
  id: `blocker:apps:${ids.join(",")}`,
  run: null,
  driver: "apps",
  driverLabel: "Apps",
  kind: "Blocker",
  title: `${ids.length} apps are running`,
  detail: "Close them",
  steps: [...steps],
  options: [
    { id: "resolve", label: "Close them", effect: "Resolve", primary: true },
    { id: "skip", label: "Skip these", effect: "Skip", primary: false },
  ],
  apps: ids.map((bundleId) => ({ bundleId, name: nameOf(bundleId), bundle: null, note: null })),
});

interface Preflight {
  readonly asks: ReadonlyArray<Ask>;
  readonly withheld?: ReadonlyArray<{ actions: ReadonlyArray<string>; reason: string }>;
  readonly refusal?: string | null;
}

// A gate whose preflights answer in turn (an Error: that one fails), recording what it was asked.
type Closed = ReadonlyArray<{ bundleId: string; outcome: AppOutcome; message: string }>;

const gateWith = (
  preflights: ReadonlyArray<Preflight | Error>,
  answered = "",
  apps: Closed = [],
) => {
  const said = { notices: [] as Array<string>, refusals: [] as Array<string> };
  const calls: Array<string> = [];
  const started: Array<ReadonlyArray<string>> = [];
  const queue = [...preflights];
  const rpc = {
    cleanPreflight: () => {
      calls.push("preflight");
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
    answerAsk: (input: { ask: string }) => {
      calls.push(`answer ${input.ask}`);
      const done: JobView = {
        _tag: "Done",
        id: "job_1",
        at: 0,
        value: { message: answered, run: null, apps },
      };
      return Promise.resolve(done);
    },
  };
  const ports: GatePorts = {
    rpc: rpc as unknown as AsksRpc,
    jobs: { job: () => Promise.resolve(null) },
    proceed: (_snapshot, picked) => {
      started.push(picked.map((one) => one.id));
      return Promise.resolve();
    },
    notice: (text) => said.notices.push(text),
    refuse: (why) => said.refusals.push(why),
  };
  const gate = createRoot(() => createGate(ports));
  return { gate, said, calls, started };
};

describe("Clean's gate before a run", () => {
  test("a measurement no run may start from: said where Clean is; nothing asked, closed or started", async () => {
    const why = "config.json changed since measurement 2 was taken: measure again";
    const { gate, said, calls, started } = gateWith([{ asks: [], refusal: why }]);
    await gate.open(2, [chosen("a")]);
    assert.deepEqual(said.refusals, [why]);
    assert.equal(gate.pending(), null);
    assert.deepEqual(gate.asks(), []);
    assert.deepEqual(started, []);
    assert.deepEqual(calls, ["preflight"]);
  });

  test("a preflight that fails is said, never taken for nothing in the way: no run starts", async () => {
    const { gate, started } = gateWith([new Error("the server part did not answer")]);
    await assert.rejects(gate.open(2, [chosen("a")]), /did not answer/);
    assert.deepEqual(started, []);
  });

  test("what the host is in the way of leaves the choice, with why; the rest goes on", async () => {
    const reason = "needs OpenCode closed, and OpenCode runs this cleanup";
    const { gate, said, started } = gateWith([
      { asks: [], withheld: [{ actions: ["opencode"], reason }] },
    ]);
    await gate.open(2, [chosen("opencode"), chosen("a")]);
    assert.deepEqual(started, [["a"]]);
    assert.match(
      said.notices[0] ?? "",
      /Left out of this cleanup: opencode: needs OpenCode closed/,
    );
  });

  test("the apps ask answered: each app's row says how it went while one still runs", async () => {
    const outcome = "Paintbox: closed\nDocker Desktop: it is asking you something";
    const { gate, calls, started } = gateWith(
      [
        { asks: [appsAsk(["com.docker.docker", "dev.fixture.paintbox"], ["a", "b"])] },
        { asks: [appsAsk(["com.docker.docker"], ["b"])] },
      ],
      outcome,
      [
        { bundleId: "com.docker.docker", outcome: "Asking", message: "answer it in Docker" },
        { bundleId: "dev.fixture.paintbox", outcome: "Closed", message: "Paintbox: closed" },
      ],
    );
    await gate.open(2, [chosen("a"), chosen("b")]);
    const [first] = gate.asks();
    assert.ok(first !== undefined);
    const answering = gate.answerServer(first.ask, first.ask.options[0]!);
    assert.deepEqual(
      gate.pending()?.apps.map((entry) => entry.status),
      ["Closing", "Closing"],
      "every row says Closing… at once",
    );
    await answering;
    assert.deepEqual(
      gate.pending()?.apps.map((entry) => [entry.app.name, entry.status, entry.message]),
      [
        ["Docker Desktop", "Asking", "answer it in Docker"],
        ["Paintbox", "Closed", null],
      ],
      "the closed app keeps its row; the one asking says so",
    );
    assert.equal(gate.asks()[0]?.ask.id, "blocker:apps:com.docker.docker");
    assert.deepEqual(calls, [
      "preflight",
      "answer blocker:apps:com.docker.docker,dev.fixture.paintbox",
      "preflight",
    ]);
    assert.deepEqual(started, []);
  });

  test("an app closed from its row: only it is asked; the cleaning waits for the bar's Clean", async () => {
    const both = appsAsk(["com.docker.docker", "dev.fixture.paintbox"], ["a", "b"]);
    const { gate, calls, started } = gateWith(
      [{ asks: [both] }, { asks: [appsAsk(["com.docker.docker"], ["b"])] }, { asks: [] }],
      "Paintbox: closed",
      [{ bundleId: "dev.fixture.paintbox", outcome: "Closed", message: "Paintbox: closed" }],
    );
    await gate.open(2, [chosen("a"), chosen("b")]);
    await gate.closeApp("dev.fixture.paintbox");
    assert.deepEqual(
      gate.pending()?.apps.map((entry) => entry.status),
      ["Open", "Closed"],
    );
    await gate.closeApp("com.docker.docker");
    assert.deepEqual(
      gate.pending()?.apps.map((entry) => entry.status),
      ["Closed", "Closed"],
    );
    assert.deepEqual(started, [], "closing apps from their rows starts nothing");
    assert.deepEqual(calls, [
      "preflight",
      "answer blocker:apps:dev.fixture.paintbox",
      "preflight",
      "answer blocker:apps:com.docker.docker",
      "preflight",
    ]);
    await gate.go();
    assert.deepEqual(started, [["a", "b"]], "the bar's Clean starts it");
  });

  test("Skip in the bar: the apps still open leave this cleanup, the rest is cleaned", async () => {
    const { gate, started } = gateWith([{ asks: [appsAsk(["com.docker.docker"], ["b"])] }]);
    await gate.open(2, [chosen("a"), chosen("b")]);
    const [asked] = gate.asks();
    assert.ok(asked !== undefined);
    await gate.answerLocal(asked.ask, asked.ask.options[1]!);
    assert.deepEqual(started, [["a"]]);
    assert.equal(gate.pending(), null);
  });
});
