// The window's RPC requests time out: the desktop app's request queue (`server-request-queue` in the
// app bundle) aborts a request after 60 s without response headers (requestHeadersTimeoutMs =
// 60_000; 10 min only for its own setup requests), and runs at most 4 requests, 2 of them slow, at
// once. Work inside a request was interrupted with it, so every RPC answers within ANSWER_WITHIN and
// longer work runs as a job, forked into the plugin's scope: neither a timed-out request nor a
// closed window interrupts it. Starting work whose key is running joins that job; only the owner
// stops one (`stop`).
import { Cause, Clock, Data, Duration, Effect, Exit, Fiber, Option } from "effect";
import { logFailure } from "../diagnostics.ts";
import type { JobView } from "../rpc.ts";

export const ANSWER_WITHIN = Duration.millis(1500);
export const KEEP_FINISHED_MS = 10 * 60_000;

// What the job's work failed with, in words the owner can act on.
export class JobFailed extends Data.TaggedError("JobFailed")<{ readonly message: string }> {}

// Why a job stopped, in words: its error's own, or what broke.
export const failureOf = (cause: Cause.Cause<{ readonly message: string }>) => {
  const error = Cause.findErrorOption(cause);
  if (Option.isSome(error)) return error.value.message;
  if (Cause.hasInterruptsOnly(cause)) return "The work was stopped before it finished.";
  const defect = Cause.squash(cause);
  return defect instanceof Error ? defect.message : String(defect);
};

interface Entry {
  readonly id: string;
  readonly key: string;
  view: JobView;
  fiber: Fiber.Fiber<void> | null;
}

type Fork = <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<Fiber.Fiber<A, E>>;

// A job as its failure is logged: its kind, and the run it acts on; never the rest of its key,
// which may hold a draft config (`preview:{…}`).
export const jobName = (key: string) => {
  const [kind = key, run] = key.split(":");
  return kind === "act" && run !== undefined ? `act:${run}` : kind;
};

export const makeJobs = (fork: Fork) => {
  const entries = new Map<string, Entry>();
  let next = 0;

  // Forgets finished jobs nobody asked about for a while.
  const prune = (now: number) => {
    for (const [id, entry] of entries) {
      if (entry.view._tag !== "Running" && now - entry.view.at > KEEP_FINISHED_MS) {
        entries.delete(id);
      }
    }
  };

  const runningWith = (key: string) =>
    [...entries.values()].find((entry) => entry.key === key && entry.view._tag === "Running");

  // A job always ends Done or Failed, whatever stopped it: a job left
  // Running would keep the window waiting on it with no word.
  // Settled on exit, so a job stopped by the owner (interrupted) ends too.
  const settle = (entry: Entry, outcome: Effect.Effect<unknown, { readonly message: string }>) =>
    outcome.pipe(
      Effect.tapCause((cause) => logFailure(`job ${jobName(entry.key)} failed`, cause)),
      Effect.onExit((exit) =>
        Effect.map(Clock.currentTimeMillis, (at) => {
          entry.view = Exit.isSuccess(exit)
            ? { _tag: "Done", id: entry.id, at, value: exit.value }
            : { _tag: "Failed", id: entry.id, at, message: failureOf(exit.cause) };
        }),
      ),
      Effect.ignore,
    );

  const launch = (key: string, work: Effect.Effect<unknown, { readonly message: string }>) =>
    Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis;
      prune(startedAt);
      next += 1;
      const id = `job_${next}`;
      const entry: Entry = { id, key, view: { _tag: "Running", id, startedAt }, fiber: null };
      entries.set(id, entry);
      const fiber = yield* fork(settle(entry, work));
      entry.fiber = fiber;
      return { entry, fiber };
    });

  // Starts `work` under `key`, or joins the job running under it; answers
  // within ANSWER_WITHIN with the job, done or not.
  const start = (key: string, work: Effect.Effect<unknown, { readonly message: string }>) =>
    Effect.gen(function* () {
      const running = runningWith(key);
      if (running !== undefined) return running.view;
      const { entry, fiber } = yield* launch(key, work);
      // Waiting is interrupted at the deadline; the job is not.
      yield* Fiber.await(fiber).pipe(Effect.timeoutOption(ANSWER_WITHIN));
      return entry.view;
    });

  // Interrupts the running jobs whose key starts so, and waits for them.
  const stop = (prefix: string) =>
    Effect.gen(function* () {
      const running = [...entries.values()].filter(
        (entry) => entry.key.startsWith(prefix) && entry.view._tag === "Running",
      );
      const fibers = running.flatMap((entry) => (entry.fiber === null ? [] : [entry.fiber]));
      yield* Effect.forEach(fibers, (fiber) => Fiber.interrupt(fiber), { discard: true });
      return fibers.length;
    });

  const view = (id: string) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      prune(now);
      return Option.getOrNull(Option.fromNullishOr(entries.get(id)?.view));
    });

  return { start, view, stop };
};

export type Jobs = ReturnType<typeof makeJobs>;
