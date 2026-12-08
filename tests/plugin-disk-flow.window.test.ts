// The cleaning the Disk panel follows: a read that fails while the run acts never ends it (the run
// goes on in the server part either way): the bar says so and reads again; a server part that
// restarted and forgot the job leaves the panel following the run itself; a panel opened while a
// run acts follows it, once. Driven through createFlow on Solid's browser build.
import assert from "node:assert/strict";
import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { createFlow, follow, type Ports } from "../plugin/src/gui/disk/flowState.ts";
import type { FlowEvent } from "../plugin/src/gui/disk/flowModel.ts";
import type { JobView, Status } from "../plugin/src/rpc.ts";
import { runView, stepView } from "./support/views.ts";

const RUNNING_JOB: JobView = { _tag: "Running", id: "job_1", startedAt: 0 };
const steps = [stepView("a", "Approved")];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// Ports whose run reads answer from `runs` in turn (an Error: that read fails).
const portsOf = (answers: {
  readonly runs: ReadonlyArray<"Running" | "Completed" | Error>;
  readonly jobs: ReadonlyArray<JobView | null>;
  readonly status?: ReadonlyArray<boolean>;
}) => {
  const sent: Array<FlowEvent["_tag"]> = [];
  const lost: Array<string | null> = [];
  const runs = [...answers.runs];
  const jobs = [...answers.jobs];
  const running = [...(answers.status ?? [])];
  const rpc = {
    run: () => {
      const next = runs.length > 1 ? runs.shift() : runs[0];
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(runView(steps, next ?? "Completed"));
    },
    job: () => Promise.resolve(jobs.length > 1 ? jobs.shift() : jobs[0]),
    status: () => Promise.resolve({ running: running.shift() ?? false }),
  };
  const ports: Ports = {
    rpc: rpc as unknown as Ports["rpc"],
    send: (event) => sent.push(event._tag),
    isStale: () => false,
    refresh: () => null,
    lost: (message) => lost.push(message),
  };
  return { ports, sent, lost };
};

const flush = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe("following a run", () => {
  test("a read that fails while the run acts is said, read again, and ends nothing", async () => {
    const { ports, sent, lost } = portsOf({
      runs: [new Error("timed out"), new Error("timed out"), "Running", "Completed"],
      jobs: [RUNNING_JOB, { _tag: "Done", id: "job_1", at: 0, value: null }],
    });
    const done = follow(ports, "r7", RUNNING_JOB, 1);
    await flush(10_000);
    await done;
    assert.deepEqual(lost.slice(0, 3), ["timed out", "timed out", null]);
    assert.ok(!sent.includes("Fail"));
    assert.equal(sent.at(-1), "Finished");
  });

  test("a server part that restarted and forgot the job: the run itself is followed to its end", async () => {
    const { ports, sent } = portsOf({
      runs: ["Running", "Running", "Completed"],
      jobs: [null],
      status: [true, true, false],
    });
    const done = follow(ports, "r7", RUNNING_JOB, 1);
    await flush(10_000);
    await done;
    assert.equal(sent.at(-1), "Finished");
  });

  test("reads that fail for half a minute in a row end the following, with why", async () => {
    const { ports } = portsOf({ runs: [new Error("gone")], jobs: [RUNNING_JOB] });
    const done = follow(ports, "r7", RUNNING_JOB, 1).then(() => "finished", String);
    await flush(40_000);
    assert.equal(await done, "Error: gone");
  });
});

// The status as the feed has it: the newest run, r7, is acting.
const statusOf = (): Status => ({
  running: true,
  sessions: {},
  sessionDir: "/s",
  diskStrip: true,
  latest: {
    ref: "r7",
    status: "Running",
    createdAt: 1,
    awaiting: 0,
    frees: 0,
    decided: 0,
    configChanged: false,
  },
});

describe("a panel opened while a run acts", () => {
  test("follows it to its summary, once", async () => {
    const runs: Array<"Running" | "Completed"> = ["Running", "Running", "Completed"];
    const client = {
      rpc: () => ({
        run: () => Promise.resolve(runView(steps, runs.length > 1 ? runs.shift()! : runs[0]!)),
        status: () => Promise.resolve({ running: runs.length > 1 }),
        listAsks: () => Promise.resolve({ asks: [] }),
      }),
    };
    await createRoot(async (dispose: () => void) => {
      const [known, setKnown] = createSignal<Status | null | undefined>(statusOf());
      const flow = createFlow(client as never, { known, refresh: () => null });
      await flush(0);
      assert.equal(flow.flow()._tag, "Progress");
      await flush(5000);
      assert.equal(flow.flow()._tag, "Summary");
      flow.back();
      // A status read before the run ended still says it runs: it is not followed again.
      setKnown({ ...statusOf() });
      await flush(0);
      assert.equal(flow.flow()._tag, "Overview");
      dispose();
    });
  });
});
