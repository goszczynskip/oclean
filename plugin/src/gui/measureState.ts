// Measuring runs on the server part, outlives the window, and starts only from the owner's click or
// command. Polls every second while a job runs, else backing off to every half minute (with the
// database's mtime, to take a measurement the scheduled automation made, and again after a failed
// read). A hidden window asks nothing. Every request is numbered (measureTrack.ts): a slow answer
// never puts back what a newer one replaced.
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import { MacCleanup, type MeasureJobState, type VolumeNow } from "../rpc.ts";
import { failureOf, knownOf } from "./load.ts";
import {
  jobNow,
  measuring,
  screenOf,
  type TrackEvent,
  track,
  type Tracked,
  UNKNOWN,
} from "./measureTrack.ts";
import { createTicker, withDeadline } from "./ticker.ts";
import { pageShown } from "./visibility.ts";
import { messageOf } from "./words.ts";

const RUNNING_MS = 1000;
const IDLE_MS = 30_000;
// The start reads the newest measurement with the CLI before it takes the job.
const START_MS = 60_000;

export const createMeasure = (client: Context["client"]) => {
  const rpc = client.rpc(MacCleanup);
  const [state, setState] = createSignal<Tracked>(UNKNOWN);
  const [now, setNow] = createSignal(Date.now());
  // The volume as the system says it, for before the first measurement.
  const [volume, setVolume] = createSignal<VolumeNow | null>(null);
  // When the database had last changed as the stored measurement shown was read.
  let readAt = 0;

  const send = (event: TrackEvent) => {
    const next = track(state(), event);
    setState(next.state);
    return next;
  };

  const load = async (): Promise<void> => {
    const { seq } = send({ _tag: "ViewAsked" });
    try {
      const at = (await rpc.changed({})).at;
      const view = await rpc.measure({});
      if (view === null && volume() === null) setVolume(await rpc.volume({}).catch(() => null));
      const before = state().view.applied;
      send({ _tag: "ViewRead", seq, view });
      // Only an answer taken says what the database was as it was read.
      if (state().view.applied !== before) readAt = Math.max(readAt, at);
    } catch (error) {
      send({ _tag: "ViewFailed", seq, message: messageOf(error) });
    }
  };

  // A job that ended, however it ended, may have left a new measurement: the
  // screen keeps measuring until it is read.
  const askJob = async (start: boolean) => {
    const { seq } = send({ _tag: "JobAsked", start });
    let job: MeasureJobState;
    try {
      // A start not answered in time is taken back (measuring shows again
      // once a poll sees the job); a poll's deadline is the ticker's.
      job = start ? await withDeadline(rpc.measureStart({}), START_MS) : await rpc.measureJob({});
    } catch (error) {
      send({ _tag: "JobFailed", seq, start, message: messageOf(error) });
      return;
    }
    setNow(Date.now());
    if (send({ _tag: "JobRead", seq, start, job }).reload) await load();
  };

  // A measurement made elsewhere (the scheduled automation) moved the
  // database, or the view shown could not be read: read it again.
  const notice = async () => {
    if (measuring(state())) return;
    const failed = failureOf(state().view.load) !== null;
    if (failed || (await rpc.changed({})).at > readAt) await load();
  };

  // A measurement going keeps the pace fast.
  const poll = async () => {
    await askJob(false);
    await notice().catch(() => null);
    return measuring(state());
  };

  const ticker = createTicker({ check: poll, fastMs: RUNNING_MS, slowMs: IDLE_MS });
  const subscription = ticker.subscribe(false);

  const measureNow = async () => {
    await askJob(true);
    ticker.poke();
  };

  // Stops polling; the window does it as the plugin goes away.
  const stop = subscription.close;

  // The job is asked after the stored measurement was read.
  const [loaded, setLoaded] = createSignal(false);
  createEffect(() => subscription.show(loaded() && pageShown()));
  void load().then(() => setLoaded(true));
  onCleanup(stop);

  // Each poll sets a new state; what reads these changes only when they do,
  // so a poll that changed nothing rebuilds no row (a rebuilt row loses its
  // hover, its open tooltip and its focus).
  const view = createMemo(() => knownOf(state().view.load));
  const job = createMemo(() => jobNow(state()));
  const screen = createMemo(() => screenOf(state()));
  const running = createMemo(() => measuring(state()));
  // The owner asked to measure and the start has not answered.
  const starting = createMemo(() => state().starting);
  // Why the newest read of the view, or of the job, failed; null once one
  // answers again.
  const failure = createMemo(() => failureOf(state().view.load) ?? failureOf(state().job.load));

  return {
    view,
    job,
    screen,
    volume,
    failure,
    now,
    running,
    starting,
    measureNow: () => void measureNow(),
    // Reads the stored measurement again: a run that ended took some of it (domain/settled.ts).
    reload: () => void load(),
    stop,
  };
};

export type Measure = ReturnType<typeof createMeasure>;
