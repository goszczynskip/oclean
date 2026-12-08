// While the steps act, the window reads the run every second.
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import { CleanStarted, type JobView, type MeasureView } from "../../rpc.ts";
import { type Rpc, rpcOf } from "../appsState.ts";
import { JobFailed, untilDone, wait } from "../jobs.ts";
import type { StatusFeed } from "../statusFeed.ts";
import { messageOf } from "../words.ts";
import { type Flow, type FlowEvent, OVERVIEW, runOf, step } from "./flowModel.ts";
import { requestOf, type ChosenAction } from "./cleanModel.ts";
import { followedOf } from "./askModel.ts";
import {
  type AskedRun,
  type AsksRpc,
  asksRpcOf,
  createGate,
  createRunAsks,
  type Gate,
} from "./askState.ts";
import { createAnswers } from "./answerState.ts";
import type { ProgressRun } from "./progressModel.ts";

const POLL_MS = 1000;

// The newest run's statuses whose asks show without the flow following it.
const ASKING: ReadonlySet<string> = new Set(["AwaitingConsent", "Interrupted"]);

export interface Ports {
  readonly rpc: Rpc;
  readonly send: (event: FlowEvent) => void;
  // Whether the follow loop that started at this generation should stop.
  readonly isStale: (generation: number) => boolean;
  readonly refresh: () => unknown;
  // A read failed and the loop goes on (the reason), or reads answer again (null).
  readonly lost: (message: string | null) => void;
}

// Reads that fail in a row before the panel stops following: half a minute.
const LOST_LIMIT = 30;

export const loadRun = async (rpc: Rpc, ref: string) => {
  const run = await rpc.run({ run: ref });
  if (run === null) throw new JobFailed(`run ${ref} is gone`);
  return run;
};

// Reads once a second until `read` says the run ended; a read that fails
// does not end it (the run goes on in the server part either way): the panel
// says so and reads again.
const poll = async (ports: Ports, generation: number, read: () => Promise<boolean>) => {
  let lost = 0;
  while (!ports.isStale(generation)) {
    await wait(POLL_MS);
    if (ports.isStale(generation)) return;
    try {
      const ended = await read();
      lost = 0;
      ports.lost(null);
      if (ended) return;
    } catch (error) {
      lost += 1;
      if (lost >= LOST_LIMIT) throw error;
      ports.lost(messageOf(error));
    }
  }
};

const finish = async (ports: Ports, ref: string) => {
  ports.send({ _tag: "Finished", run: await loadRun(ports.rpc, ref) });
  void ports.refresh();
};

// Follows a run without its job (one this panel did not start, or whose job
// the server part forgot as it restarted): until no process acts on it.
export const followRun = async (ports: Ports, ref: string, generation: number) => {
  await poll(ports, generation, async () => {
    const run = await loadRun(ports.rpc, ref);
    ports.send({ _tag: "RunUpdated", run });
    const status = await ports.rpc.status({});
    return run.status !== "Running" && status?.running !== true;
  });
  if (!ports.isStale(generation)) await finish(ports, ref);
};

// Reads the run while the job acts; then the run as it ended.
export const follow = async (ports: Ports, ref: string, first: JobView, generation: number) => {
  let job: JobView | null = first;
  if (job._tag === "Running") {
    const id = job.id;
    await poll(ports, generation, async () => {
      ports.send({ _tag: "RunUpdated", run: await loadRun(ports.rpc, ref) });
      job = await ports.rpc.job({ id });
      return job?._tag !== "Running";
    });
  }
  if (ports.isStale(generation)) return;
  if (job === null) return followRun(ports, ref, generation);
  if (job._tag === "Failed") throw new JobFailed(job.message);
  await finish(ports, ref);
};

// What changes the run's asks: its status, its steps ending, a pause.
const askedKey = (run: ProgressRun) => {
  const ended = run.steps.filter(
    (one) => !["Approved", "Pending", "Executing"].includes(one.state),
  );
  return `${run.ref}|${run.status}|${ended.length}|${String(run.paused ?? "")}`;
};

interface CleanPorts {
  readonly rpc: Rpc;
  readonly asksRpc: AsksRpc;
  readonly send: (event: FlowEvent) => void;
  readonly attempt: (work: () => Promise<void>) => Promise<void>;
  readonly track: (ref: string, job: JobView) => Promise<void>;
}

// Clean in the Overview: what the selection means in the measurement the
// owner looks at; what is in the way or removes for good asked first (the
// gate), then the run of it.
const cleanFlow = (ports: CleanPorts) => {
  const { rpc, send } = ports;
  // Clean is reading the measured items; why it found nothing to clean.
  const [preparing, setPreparing] = createSignal(false);
  const [notice, setNotice] = createSignal<string | null>(null);
  // Why no run may start from the measurement Clean was asked for, as the preflight said; null
  // until it says so. The measurement's own view may say it first (Footer).
  const [refusal, setRefusal] = createSignal<{ snapshot: number; why: string } | null>(null);

  // The run of the chosen actions: everything confirmed, else the safe ones.
  const proceed = (snapshot: number, chosen: ReadonlyArray<ChosenAction>, confirmed: boolean) => {
    const request = requestOf(chosen, confirmed);
    if (request.select.length === 0) return Promise.resolve();
    send({ _tag: "Clean" });
    return ports.attempt(async () => {
      const job = rpc.cleanFromMeasure({ snapshot, ...request });
      const started = await untilDone(rpc, job, CleanStarted);
      send({ _tag: "Started", run: started.run, selected: started.selected });
      await ports.track(started.run.ref, started.job);
    });
  };

  let asked = 0;
  const gate = createGate({
    rpc: ports.asksRpc,
    jobs: rpc,
    proceed,
    notice: setNotice,
    refuse: (why) => setRefusal({ snapshot: asked, why }),
  });

  const clean = async (chosen: ReadonlyArray<ChosenAction>, view: MeasureView) => {
    setNotice(null);
    setRefusal(null);
    asked = view.snapshot;
    setPreparing(true);
    try {
      if (chosen.length === 0) {
        setNotice("Nothing in the selection can be cleaned now.");
        return;
      }
      await gate.open(view.snapshot, chosen);
    } catch (error) {
      setNotice(messageOf(error));
    } finally {
      setPreparing(false);
    }
  };

  // The refusal of this measurement, if the preflight gave one.
  const refusalOf = (snapshot: number) => {
    const now = refusal();
    return now?.snapshot === snapshot ? now.why : null;
  };

  return { gate, preparing, notice, setNotice, clean, refusalOf };
};

// The run whose asks show: the one the flow follows, else the newest one
// when it waits for decisions or stopped before it finished.
const askedOf = (flow: Flow, status: StatusFeed["known"]): AskedRun | null => {
  const shown = runOf(flow);
  if (shown !== null) return { ref: shown.run.ref, run: shown.run, key: askedKey(shown.run) };
  const latest = status()?.latest;
  if (latest === null || latest === undefined || !ASKING.has(latest.status)) return null;
  return { ref: latest.ref, run: null, key: `${latest.ref}|${latest.status}|${latest.awaiting}` };
};

interface FollowingPorts {
  readonly known: StatusFeed["known"];
  // Nothing is shown or asked: the panel may show a run.
  readonly idle: () => boolean;
  readonly shown: () => string | null;
  readonly attach: (ref: string) => Promise<void>;
}

// A run some process acts on that the panel does not show (started before it
// opened, by the schedule, by /cleanup): the panel follows it, each run once.
const createFollowing = (ports: FollowingPorts) => {
  const seen = new Set<string>();
  createEffect(() => {
    const shown = ports.shown();
    if (shown !== null) seen.add(shown);
  });
  createEffect(() => {
    const status = ports.known();
    const latest = status?.latest;
    if (status?.running !== true || latest?.status !== "Running") return;
    if (seen.has(latest.ref) || !untrack(ports.idle)) return;
    seen.add(latest.ref);
    void ports.attach(latest.ref);
  });
};

// What the bottom bar and an app's row do to Clean's asks (askState.ts createGate).
const appsOf = (gate: Gate) => ({
  closeApp: gate.closeApp,
  closeOpen: gate.closeOpen,
  go: gate.go,
  cancel: gate.cancel,
});

export const createFlow = (
  client: Context["client"],
  feed: Pick<StatusFeed, "known" | "refresh">,
) => {
  const rpc: Rpc = rpcOf(client);
  const asksRpc = asksRpcOf(client);
  const [flow, setFlow] = createSignal<Flow>(OVERVIEW);
  // Why the run shown could not be read just now; null while it reads.
  const [lost, setLost] = createSignal<string | null>(null);
  let generation = 0;
  let stopped = false;
  onCleanup(() => {
    stopped = true;
  });
  const send = (event: FlowEvent) => setFlow(step(flow(), event));
  const ports: Ports = {
    rpc,
    send,
    isStale: (at) => stopped || at !== generation,
    refresh: feed.refresh,
    lost: setLost,
  };
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      send({ _tag: "Fail", message: messageOf(error) });
    }
  };
  // Follows the job from now on; an older follow loop stops.
  const track = (ref: string, job: JobView) => {
    generation += 1;
    const at = generation;
    return attempt(() => follow(ports, ref, job, at));
  };
  const cleaning = cleanFlow({ rpc, asksRpc, send, attempt, track });
  const asked = createMemo(() => askedOf(flow(), feed.known));
  createFollowing({
    known: feed.known,
    idle: () =>
      flow()._tag === "Overview" && !cleaning.preparing() && cleaning.gate.pending() === null,
    shown: () => runOf(flow())?.run.ref ?? null,
    attach: (ref) => {
      generation += 1;
      const at = generation;
      return attempt(async () => {
        const run = await loadRun(rpc, ref);
        if (ports.isStale(at) || flow()._tag !== "Overview") return;
        send({ _tag: "Follow", run, selected: followedOf(run) });
        await followRun(ports, ref, at);
      });
    },
  });
  const runAsks = createRunAsks(asksRpc, (ref) => rpc.run({ run: ref }), asked);
  const answers = createAnswers({
    rpc,
    asksRpc,
    flow,
    send,
    track,
    halt: () => {
      generation += 1;
    },
    notice: cleaning.setNotice,
    gate: cleaning.gate,
    runAsks,
  });
  return {
    flow,
    lost,
    preparing: cleaning.preparing,
    notice: cleaning.notice,
    refusalOf: cleaning.refusalOf,
    clean: cleaning.clean,
    pending: cleaning.gate.pending,
    ...appsOf(cleaning.gate),
    // What the asks box shows: Clean's asks before the run, else the run's.
    asks: () => (cleaning.gate.pending() === null ? runAsks.asks() : cleaning.gate.asks()),
    ...answers,
    back: () => send({ _tag: "Back" }),
    emptyTrash: () => emptyTrashOf(rpc, flow, send, cleaning.setNotice),
  };
};

// Deletes for good what the ended run shown put in the Trash, nothing else of it; the owner
// confirmed (RunBar's TrashLine).
const emptyTrashOf = async (
  rpc: Rpc,
  flow: () => Flow,
  send: (event: FlowEvent) => void,
  notice: (message: string) => void,
) => {
  const shown = runOf(flow());
  if (shown === null) return;
  try {
    send({ _tag: "RunUpdated", run: await rpc.emptyRunTrash({ run: shown.run.ref }) });
  } catch (error) {
    notice(messageOf(error));
  }
};

export type FlowState = ReturnType<typeof createFlow>;
