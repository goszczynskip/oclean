// What the window shows while it reads the server part (laws LS1–LS5, ST1, MS1–MS3, approved by
// the owner on 2026-12-05: "the GUI sometimes shows a state as if there were no data"): on
// generated histories of requests answered late, out of order or failing, a read's answer older
// than one shown is never shown, a failed read keeps what is known, nothing known shows
// placeholders (never "nothing"), a failure is said until a newer answer succeeds, and what the
// owner did is never undone by an answer to a request sent before it. Driven through the real
// window stores (plugin/src/gui) on Solid's browser build and a server part whose every answer
// the history schedules (tests/support/oracle/fakeServer.ts); the model replays the same asks and
// answers by the rules below, written apart from production.
import { array, boolean, constantFrom, nat, oneof, record } from "fast-check";
import { differs, oracleProperty, pass, useOracleClock, type Verdict } from "@tanstack/oracles";
import { createRoot } from "solid-js";
import { vi } from "vitest";
import { failureOf, knownOf } from "../../plugin/src/gui/load.ts";
import { createLoad } from "../../plugin/src/gui/loadState.ts";
import { createMeasure } from "../../plugin/src/gui/measureState.ts";
import { createStatusFeed } from "../../plugin/src/gui/statusFeed.ts";
import type { MeasureJobState } from "../../plugin/src/rpc.ts";
import {
  type FakeServer,
  type Held,
  makeFakeServer,
  type ServerEvent,
  settle,
} from "../support/oracle/fakeServer.ts";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";

type Observation = { readonly checkpoint: string; readonly value: unknown };

// Answers the pick-th call still waiting (oldest first), with a value or a failure.
interface Answer {
  readonly k: "answer";
  readonly pick: number;
  readonly fail: boolean;
  readonly value: number;
}

const answerArb = record({
  k: constantFrom("answer" as const),
  pick: nat(3),
  fail: boolean(),
  value: nat(2),
});

// Answers (or fails) the call the op picks, if any call waits.
const answerHeld = (server: FakeServer, op: Answer, valueOf: (call: Held) => unknown) => {
  const held = server.held();
  const call = held[op.pick % Math.max(held.length, 1)];
  if (call === undefined) return;
  if (op.fail) call.fail("timed out");
  else call.answer(valueOf(call));
};

// What the window shows of a Load, as the model says it.
interface LoadShown {
  readonly tag: string;
  // Which answer the value came from (its request's number); null for none.
  readonly from: number | null;
  readonly failure: boolean;
}

// The rules every read follows, replayed on the server's events: an answer
// is taken only when its request is newer than every answer taken; a taken
// success is the value shown; a taken failure keeps the value and says why;
// a value the owner put counts as an answer to a request sent then.
const replayLoad = () => {
  let asked = 0;
  let applied = 0;
  let from: number | null = null;
  let failed = false;
  let value: unknown = null;
  const numbers = new Map<number, number>();
  const answeredAs = (seq: number, ok: boolean, answer: unknown) => {
    if (seq <= applied) return;
    applied = seq;
    failed = !ok;
    if (ok) {
      from = seq;
      value = answer;
    }
  };
  return {
    put: (answer: unknown) => {
      asked += 1;
      applied = asked;
      failed = false;
      from = asked;
      value = answer;
    },
    // The server's events, its calls numbered among the owner's puts.
    server: (event: ServerEvent) => {
      if (event.k === "asked") numbers.set(event.seq, (asked += 1));
      else answeredAs(numbers.get(event.seq) ?? 0, event.ok, event.value);
    },
    shown: (): LoadShown => {
      if (from === null) {
        return {
          tag: applied === 0 ? (asked === 0 ? "Unknown" : "Loading") : "Failed",
          from,
          failure: failed,
        };
      }
      return { tag: "Known", from, failure: failed };
    },
    value: () => value,
  };
};

// ---- LS1–LS5: one read, asked again and again, answered in any order ----

type LoadOp =
  | Answer
  | { readonly k: "refresh" }
  // The owner's action: shown at once (LS5).
  | { readonly k: "put"; readonly value: number };

const loadOpArb = oneof(
  answerArb,
  record({ k: constantFrom("refresh" as const) }),
  record({ k: constantFrom("put" as const), value: nat(2) }),
);

interface LoadPlan {
  readonly ops: ReadonlyArray<LoadOp>;
}

const driveLoad = async (plan: LoadPlan, observe: (checkpoint: string, value: unknown) => void) => {
  const server = makeFakeServer({
    families: { read: "read" },
    instant: {},
    tell: (event) => observe("server", event),
  });
  const rpc = server.client.rpc();
  const read = rpc["read"];
  if (read === undefined) throw new Error("no read");
  await createRoot(async (dispose: () => void) => {
    const load = createLoad(() => read({}));
    const act = (op: LoadOp) => {
      if (op.k === "refresh") void load.refresh();
      else if (op.k === "answer") answerHeld(server, op, (call) => call.seq * 10 + op.value);
      else {
        observe("put", op.value * 100);
        load.put(op.value * 100);
      }
    };
    for (const op of plan.ops) {
      act(op);
      await settle();
      const shown = load.load();
      observe("shown", {
        tag: shown._tag,
        value: shown._tag === "Known" ? shown.value : null,
        failure: failureOf(shown) !== null,
      });
    }
    dispose();
  });
};

const checkLoad = (_plan: LoadPlan, observations: ReadonlyArray<Observation>): Verdict => {
  const model = replayLoad();
  for (const { checkpoint, value } of observations) {
    if (checkpoint === "server") model.server(value as ServerEvent);
    if (checkpoint === "put") model.put(value);
    if (checkpoint !== "shown") continue;
    const seen = value as { tag: string; value: unknown; failure: boolean };
    const expected = model.shown();
    const verdict =
      differs(
        "shown",
        "LS3 nothing known is Unknown or Loading, every read failed is Failed, never a value",
        seen.tag,
        expected.tag,
      ) ??
      differs(
        "shown",
        "LS1 the value shown is the newest answer taken: an answer older than one shown is dropped; LS2 a failed read keeps the value; LS5 an answer to a request sent before the owner's action never undoes it",
        seen.value,
        expected.tag === "Known" ? model.value() : null,
      ) ??
      differs(
        "shown",
        "LS4 a failure is said until a newer answer succeeds",
        seen.failure,
        expected.failure,
      );
    if (verdict !== undefined) return verdict;
  }
  return pass;
};

oracleProperty<LoadPlan, null>({
  id: "loads",
  law: {
    statement:
      "For every history of reads asked again and again, answered late, out of order or failing, and of values the owner put: what is shown is the newest answer taken, an answer to a request older than one already taken is dropped (LS1); a failed read keeps the value known and says why (LS2, LS4); before any answer it is Unknown or Loading and after only failures Failed, never a value (LS3); a failure is said until a newer answer succeeds (LS4); a value put by the owner is never replaced by an answer to a request sent before it (LS5)",
    authority:
      "owner report and principle 2026-12-05 (no state shown as if there were no data; out-of-order polls dropped; known data kept while refetching; optimistic actions reconciled)",
    limits:
      "One read at a time per store; the answer's value is opaque (identity kept for an equal answer is plugin-disk-items.test.ts's)",
  },
  owns: ["plugin/src/gui/load.ts", "plugin/src/gui/loadState.ts"],
  histories: {
    arbitrary: record({ ops: array(loadOpArb, { minLength: 1, maxLength: 12 }) }),
    runs: 60,
    fixedSeeds: [1],
    fixed: [
      {
        name: "two reads out; the newer answers first, the older is dropped",
        history: {
          ops: [
            { k: "refresh" },
            { k: "refresh" },
            { k: "answer", pick: 1, fail: false, value: 0 },
            { k: "answer", pick: 0, fail: false, value: 0 },
          ],
        },
      },
      {
        name: "known, then a read fails: the value stays, with why",
        history: {
          ops: [
            { k: "refresh" },
            { k: "answer", pick: 0, fail: false, value: 1 },
            { k: "refresh" },
            { k: "answer", pick: 0, fail: true, value: 0 },
          ],
        },
      },
      {
        name: "a read out, the owner acts, the read answers: the action stays",
        history: {
          ops: [
            { k: "refresh" },
            { k: "put", value: 2 },
            { k: "answer", pick: 0, fail: false, value: 0 },
          ],
        },
      },
    ],
  },
  model: () => null,
  driver: recording(driveLoad),
  check: (plan, observations) => thrownVerdict(observations) ?? checkLoad(plan, observations),
});

// ---- ST1: the status feed ----

type StatusOp = Answer | { readonly k: "poke" } | { readonly k: "wait" };

const statusOpArb = oneof(
  answerArb,
  record({ k: constantFrom("poke" as const) }),
  record({ k: constantFrom("wait" as const) }),
);

interface StatusPlan {
  readonly ops: ReadonlyArray<StatusOp>;
}

// The CLI's status: value 0 says there is no config; else a status.
const statusOf = (seq: number, value: number) =>
  value === 0 ? null : { running: false, sessions: {}, sessionDir: `/s/${seq}`, latest: null };

const statusShown = (load: ReturnType<ReturnType<typeof createStatusFeed>["status"]>) => {
  const known = knownOf(load);
  return {
    noConfig: known === null,
    from: known === null || known === undefined ? null : Number(known.sessionDir.slice(3)),
    pending: load._tag === "Unknown" || load._tag === "Loading",
  };
};

const driveStatus = async (
  plan: StatusPlan,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const clock = useOracleClock();
  try {
    const server = makeFakeServer({
      families: { status: "status" },
      instant: {},
      tell: (event) => observe("server", event),
    });
    await createRoot(async (dispose: () => void) => {
      const feed = createStatusFeed(server.client as never);
      await settle();
      for (const op of plan.ops) {
        if (op.k === "poke") feed.refresh();
        else if (op.k === "wait") await vi.advanceTimersByTimeAsync(5000);
        else answerHeld(server, op, (call) => statusOf(call.seq, op.value));
        await settle();
        observe("shown", statusShown(feed.status()));
      }
      dispose();
    });
  } finally {
    clock.release();
  }
};

const checkStatus = (_plan: StatusPlan, observations: ReadonlyArray<Observation>): Verdict => {
  const model = replayLoad();
  for (const { checkpoint, value } of observations) {
    if (checkpoint === "server") model.server(value as ServerEvent);
    if (checkpoint !== "shown") continue;
    const shown = model.shown();
    const answer = model.value();
    const known = shown.tag === "Known";
    const verdict = differs(
      "shown",
      'ST1 "there is no config" only from the CLI\'s own answer, the newest taken; a failed read keeps the status known before it; before any answer nothing is said',
      value,
      {
        noConfig: known && answer === null,
        from: known && answer !== null ? shown.from : null,
        pending: shown.tag === "Unknown" || shown.tag === "Loading",
      },
    );
    if (verdict !== undefined) return verdict;
  }
  return pass;
};

oracleProperty<StatusPlan, null>({
  id: "status-feed",
  law: {
    statement:
      "For every history of status reads (the feed's polls and the owner's pokes) answered late or failing: the panel says there is no config only when the newest status answer taken said so; a failed read keeps the status known before it; before any answer the status is not known (ST1, LS1–LS4 on the feed)",
    authority:
      'owner report 2026-12-05 (a failed status read showed "There is no config yet"); src/workflows/status.ts (null only without a config, the CLI\'s own exit code)',
    limits:
      "The feed's ticker asks one status at a time; the status's fields other than its identity are opaque",
  },
  owns: ["plugin/src/gui/statusFeed.ts"],
  histories: {
    arbitrary: record({ ops: array(statusOpArb, { minLength: 1, maxLength: 10 }) }),
    runs: 40,
    fixedSeeds: [1],
    fixed: [
      {
        name: 'known, then a read fails: never "no config"',
        history: {
          ops: [
            { k: "answer", pick: 0, fail: false, value: 1 },
            { k: "poke" },
            { k: "answer", pick: 0, fail: true, value: 0 },
          ],
        },
      },
    ],
  },
  model: () => null,
  driver: recording(driveStatus),
  check: (plan, observations) => thrownVerdict(observations) ?? checkStatus(plan, observations),
});

// ---- MS1–MS3: the measurement ----

type MeasureOp = Answer | { readonly k: "tick" } | { readonly k: "click" };

const measureOpArb = oneof(
  answerArb,
  answerArb,
  record({ k: constantFrom("tick" as const) }),
  record({ k: constantFrom("click" as const) }),
);

interface MeasurePlan {
  readonly ops: ReadonlyArray<MeasureOp>;
}

const JOBS: ReadonlyArray<MeasureJobState> = [
  { _tag: "Idle" },
  { _tag: "Running", startedAt: 0, expectedMs: 90_000, phases: [] },
  { _tag: "Failed", message: "measuring failed", at: 0, phases: [] },
];

// A stored measurement names the request that read it; value 0: none yet.
// A start answers the job it started, running.
const measureAnswer = (method: string, seq: number, value: number): unknown => {
  if (method === "measure") return value === 0 ? null : { snapshot: seq, takenAt: seq };
  return method === "measureStart" ? JOBS[1] : JOBS[value % JOBS.length];
};

const measureShown = (measure: ReturnType<typeof createMeasure>) => {
  const view = measure.view();
  return {
    screen: measure.screen(),
    from: view === null || view === undefined ? null : view.snapshot,
    running: measure.running(),
    failure: measure.failure() !== null,
  };
};

const driveMeasure = async (
  plan: MeasurePlan,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const clock = useOracleClock();
  try {
    const server = makeFakeServer({
      families: { measure: "view", measureJob: "job", measureStart: "job" },
      instant: { changed: () => ({ at: 1, configAt: 1 }), volume: () => null },
      tell: (event) => observe("server", event),
    });
    await createRoot(async (dispose: () => void) => {
      const measure = createMeasure(server.client as never);
      await settle();
      for (const op of plan.ops) {
        if (op.k === "click") measure.measureNow();
        else if (op.k === "tick") await vi.advanceTimersByTimeAsync(1000);
        else answerHeld(server, op, (call) => measureAnswer(call.method, call.seq, op.value));
        await settle();
        observe("shown", measureShown(measure));
      }
      measure.stop();
      dispose();
    });
  } finally {
    clock.release();
  }
};

// The job's rules, replayed: a poll answered while the owner's start is out
// says what was before it and is dropped; the start's answer is taken over
// every request sent before it; a job seen to end keeps measuring until a
// view asked after the end answers.
const replayMeasure = () => {
  const view = replayLoad();
  let viewAsked = 0;
  let jobAsked = 0;
  let jobApplied = 0;
  let job = "Idle";
  let jobFailed = false;
  let starting = false;
  let settleFrom = 0;
  const jobAnswered = (event: Extract<ServerEvent, { k: "answered" }>) => {
    const start = event.method === "measureStart";
    if (starting && !start) return;
    if (start) starting = false;
    if (event.seq <= jobApplied) return;
    jobApplied = event.seq;
    jobFailed = !event.ok;
    if (!event.ok) return;
    const before = job;
    job = (event.value as MeasureJobState)._tag;
    if (start) jobApplied = jobAsked;
    if (before === "Running" && job !== "Running") settleFrom = viewAsked + 1;
  };
  return {
    server: (event: ServerEvent) => {
      if (event.method === "measure") {
        if (event.k === "asked") viewAsked += 1;
        else if (settleFrom !== 0 && event.seq >= settleFrom) settleFrom = 0;
        view.server(event);
        return;
      }
      if (event.k === "answered") return jobAnswered(event);
      jobAsked += 1;
      if (event.method === "measureStart") starting = true;
    },
    shown: () => {
      const shown = view.shown();
      const value = view.value() as { snapshot: number } | null;
      const screen =
        shown.tag === "Known"
          ? value === null
            ? "FirstRun"
            : "Measured"
          : shown.tag === "Failed"
            ? "Failed"
            : "Pending";
      return {
        screen,
        from: shown.tag === "Known" && value !== null ? value.snapshot : null,
        running: starting || job === "Running" || settleFrom !== 0,
        failure: shown.failure || jobFailed,
      };
    },
  };
};

const MEASURE_LAWS = {
  screen:
    "LS3 before the stored measurement is read the panel shows placeholders (Pending), after only failed reads Failed, never the first-run card; LS2 a failed read keeps the measurement shown",
  from: "LS1 the measurement shown is the newest read taken: a read answered late never puts back an older one",
  running:
    "MS1 a click shows measuring at once, until the start answers; MS2 a job seen to end keeps measuring until a view read after it answers; MS3 a poll answered while the start is out, or older than one taken, never says the job is idle",
  failure: "LS4 a failed read of the view or the job is said until a newer read of it succeeds",
} as const;

const checkMeasure = (_plan: MeasurePlan, observations: ReadonlyArray<Observation>): Verdict => {
  const model = replayMeasure();
  for (const { checkpoint, value } of observations) {
    if (checkpoint === "server") model.server(value as ServerEvent);
    if (checkpoint !== "shown") continue;
    const seen = value as Record<keyof typeof MEASURE_LAWS, unknown>;
    const expected = model.shown();
    for (const field of Object.keys(MEASURE_LAWS) as Array<keyof typeof MEASURE_LAWS>) {
      const verdict = differs("shown", MEASURE_LAWS[field], seen[field], expected[field]);
      if (verdict !== undefined) return verdict;
    }
  }
  return pass;
};

oracleProperty<MeasurePlan, null>({
  id: "measure-reads",
  law: {
    statement:
      "For every history of the window's reads of the stored measurement and of the measuring job (its polls, the owner's clicks) answered late, out of order or failing: the panel shows placeholders until the stored measurement is read and never the first-run card for a read that failed (LS3), the measurement shown is the newest read taken (LS1) and stays through a failed read (LS2), a failure is said until a newer read succeeds (LS4); a click shows measuring at once (MS1), a job seen to end keeps measuring until its view is read (MS2), and a poll answered while the start is out or older than one taken never says idle (MS3)",
    authority:
      'owner report and principle 2026-12-05; plugin/src/gui/measureTrack.ts (the panel never falls back to "not measured yet" while a measurement ends)',
    limits:
      "The database's change stamp never moves (a measurement made elsewhere is the change feed's); the volume is never known; the job's phases are not judged",
  },
  owns: ["plugin/src/gui/measureTrack.ts", "plugin/src/gui/measureState.ts"],
  histories: {
    arbitrary: record({ ops: array(measureOpArb, { minLength: 1, maxLength: 14 }) }),
    runs: 60,
    fixedSeeds: [1],
    fixed: [
      {
        name: "the first read fails: Failed, never the first-run card",
        history: { ops: [{ k: "answer", pick: 0, fail: true, value: 0 }] },
      },
      {
        name: "measured; a poll times out, the next answers: the failure goes",
        history: {
          ops: [
            { k: "answer", pick: 0, fail: false, value: 1 },
            { k: "tick" },
            { k: "answer", pick: 0, fail: true, value: 0 },
            { k: "tick" },
            { k: "tick" },
            { k: "answer", pick: 0, fail: false, value: 0 },
          ],
        },
      },
      {
        name: "a click while a poll is out: measuring at once; the poll's idle is dropped",
        history: {
          ops: [
            { k: "answer", pick: 0, fail: false, value: 1 },
            { k: "tick" },
            { k: "click" },
            { k: "answer", pick: 0, fail: false, value: 0 },
            { k: "answer", pick: 0, fail: false, value: 0 },
          ],
        },
      },
    ],
  },
  model: () => null,
  driver: recording(driveMeasure),
  check: (plan, observations) => thrownVerdict(observations) ?? checkMeasure(plan, observations),
});
