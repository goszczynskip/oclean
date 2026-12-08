// A server part that cannot say what it asks (an older one) asks nothing before the run: each step
// is verified before it acts anyway. Never suspends: the run's asks are a Load (loadState.ts), the
// ones shown kept while they are read again.
import { type Accessor, createEffect, createSignal, on, untrack } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import { Schema } from "effect";
import type { RunView } from "../../rpc.ts";
import { type JobPoll, untilDone } from "../jobs.ts";
import { messageOf } from "../words.ts";
import { createLoad } from "../loadState.ts";
import { runAsksOf } from "./askModel.ts";
import { AppClosed, type Ask, type AskOption, MacCleanup } from "../../rpc.ts";
import type { ChosenAction } from "./cleanModel.ts";
import {
  afterPreflight,
  answerLocally,
  appsAskOf,
  closing,
  go,
  notClosing,
  openApps,
  type AskEntry,
  type AskPhase,
  asksOf,
  gateOf,
  nextOf,
  OPEN,
  type Pending,
  type Withheld,
  withoutWithheld,
  WORKING,
  withPhase,
} from "./gateModel.ts";
import type { ProgressRun } from "./progressModel.ts";

export type AsksRpc = ReturnType<typeof asksRpcOf>;

export const asksRpcOf = (client: Context["client"]) => client.rpc(MacCleanup);

interface Found {
  readonly asks: ReadonlyArray<Ask>;
  readonly withheld: ReadonlyArray<Withheld>;
  // Why no run may start from the measurement: nothing is asked then.
  readonly refusal: string | null;
}

// What the chosen actions would ask, what is left out, or why nothing may start. A preflight that
// fails says so (the caller shows it): never "nothing in the way".
const preflight = async (
  rpc: AsksRpc,
  snapshot: number,
  chosen: ReadonlyArray<ChosenAction>,
): Promise<Found> => {
  const answer = await rpc.cleanPreflight({ snapshot, select: chosen.map((one) => one.id) });
  return {
    asks: answer.asks,
    withheld: answer.withheld ?? [],
    refusal: answer.refusal ?? null,
  };
};

// What answering said: in words, and of each app asked to close.
const AnswerSaid = Schema.Struct({
  message: Schema.String,
  apps: Schema.optionalKey(Schema.Array(AppClosed)),
});
type Said = typeof AnswerSaid.Type;

export interface GatePorts {
  readonly rpc: AsksRpc;
  readonly jobs: JobPoll;
  // Starts the run of what is chosen, all of it when confirmed.
  readonly proceed: (
    snapshot: number,
    chosen: ReadonlyArray<ChosenAction>,
    confirmed: boolean,
  ) => Promise<void>;
  readonly notice: (text: string) => void;
  // No run may start from the measurement: why, where Clean is (nothing is asked).
  readonly refuse: (why: string) => void;
}

// Where the gate goes next: the owner asked, nothing left, the run, or a refusal said where Clean
// is.
const settling = (ports: GatePorts, setPending: (next: Pending | null) => void) => {
  const settle = (next: Pending) => {
    const step = nextOf(next);
    if (step === "Ask") {
      setPending(next);
      return Promise.resolve();
    }
    setPending(null);
    if (step === "Nothing") {
      ports.notice("Nothing is left to clean.");
      return Promise.resolve();
    }
    return ports.proceed(next.snapshot, next.chosen, next.confirmed);
  };

  // What the preflight found, for what is chosen: a refusal ends the asking (said where Clean
  // is), the withheld actions leave the choice (said in the notice), the rest is asked.
  const settleFound = (
    base: Pending,
    found: Found,
    said: string | null,
    apps: ReadonlyArray<AppClosed> = [],
  ) => {
    if (found.refusal !== null) {
      setPending(null);
      ports.refuse(found.refusal);
      return Promise.resolve();
    }
    const kept = withoutWithheld(base.chosen, found.withheld);
    if (kept.said !== null && kept.chosen.length === 0) {
      setPending(null);
      ports.notice(`${kept.said} Nothing else is left to clean.`);
      return Promise.resolve();
    }
    if (kept.said !== null) ports.notice(kept.said);
    return settle(afterPreflight({ ...base, chosen: kept.chosen }, found.asks, said, apps));
  };

  return { settle, settleFound };
};

// The gate's state: what is pending, how it changes, and the preflight asked again.
const createCore = (ports: GatePorts) => {
  const [pending, setPending] = createSignal<Pending | null>(null);
  const { settle, settleFound } = settling(ports, setPending);

  const update = (change: (now: Pending) => Pending) => {
    const now = pending();
    if (now !== null) setPending(change(now));
  };
  const mark = (id: string, phase: AskPhase) => update((now) => withPhase(now, id, phase));

  // The preflight asks again: an ask that was set to clear and is still there says so, with what
  // answering it did (afterPreflight), each app's row with how asking it went. A preflight that
  // fails says why on the ask.
  const askAgain = async (id: string, answered: Said | null) => {
    const before = pending();
    if (before === null) return;
    let found: Found;
    try {
      found = await preflight(ports.rpc, before.snapshot, before.chosen);
    } catch (error) {
      mark(id, { _tag: "Failed", message: messageOf(error) });
      return;
    }
    const latest = pending();
    if (latest === null) return;
    await settleFound(latest, found, answered?.message ?? null, answered?.apps ?? []);
  };

  // The server part answers `ask` (the id it is sent as may name fewer apps); a failure is said on
  // the ask, after `undo`; else the preflight asks again.
  const answer = async (ask: Ask, sentAs: string, option: string, undo?: () => void) => {
    let answered: Said;
    try {
      const job = ports.rpc.answerAsk({ run: null, ask: sentAs, option });
      answered = await untilDone(ports.jobs, job, AnswerSaid);
    } catch (error) {
      undo?.();
      mark(ask.id, { _tag: "Failed", message: messageOf(error) });
      return;
    }
    await askAgain(ask.id, answered);
  };

  return { pending, setPending, settle, settleFound, update, mark, askAgain, answer };
};

type Core = ReturnType<typeof createCore>;

// Closing apps before a run: all that are still open (Close and clean, Try again), or one from its
// row, which holds the cleaning until the bar's Clean. Their rows say "Closing…" at once.
const appsClosing = (core: Core) => {
  const close = async (ask: Ask, bundleIds: ReadonlyArray<string>, whole: boolean) => {
    if (whole) core.mark(ask.id, WORKING);
    core.update((now) => ({ ...closing(now, bundleIds), hold: !whole }));
    const sentAs = whole ? ask.id : `blocker:apps:${bundleIds.join(",")}`;
    await core.answer(ask, sentAs, "resolve", () =>
      core.update((now) => notClosing(now, bundleIds)),
    );
  };
  const appsAsk = () => {
    const now = core.pending();
    return now === null ? undefined : appsAskOf(now.asks);
  };
  return {
    close,
    closeApp: async (bundleId: string) => {
      const asked = appsAsk();
      if (asked !== undefined) await close(asked.ask, [bundleId], false);
    },
    closeOpen: async () => {
      const now = core.pending();
      const asked = appsAsk();
      if (now === null || asked === undefined) return;
      await close(
        asked.ask,
        openApps(now).map((entry) => entry.app.bundleId),
        true,
      );
    },
  };
};

// Clean's asks while the owner answers them; the run starts once nothing is
// left to ask.
export const createGate = (ports: GatePorts) => {
  const core = createCore(ports);
  const { pending, setPending, settle, settleFound, mark } = core;
  const apps = appsClosing(core);

  // The server part answers (closes the apps as their profiles say), then the preflight asks
  // again; what it said of each app stays on its row while one is still in the way.
  const answerServer = async (ask: Ask, option: AskOption) => {
    if (ask.apps !== undefined && option.effect === "Resolve") {
      await apps.close(
        ask,
        ask.apps.map((app) => app.bundleId),
        true,
      );
      return;
    }
    mark(ask.id, WORKING);
    await core.answer(ask, ask.id, option.id);
  };

  // Try again before a run: nothing to answer, the preflight asks again.
  const recheck = async (ask: Ask) => {
    mark(ask.id, WORKING);
    await core.askAgain(ask.id, null);
  };

  const answerLocal = (ask: Ask, option: AskOption) => {
    const now = pending();
    if (now === null) return Promise.resolve();
    const next = answerLocally(now, ask, option.effect);
    if (next === null) {
      setPending(null);
      return Promise.resolve();
    }
    return settle(next);
  };

  return {
    pending,
    asks: (): ReadonlyArray<AskEntry> => {
      const now = pending();
      return now === null ? [] : asksOf(now);
    },
    open: async (snapshot: number, chosen: ReadonlyArray<ChosenAction>) =>
      settleFound(gateOf(snapshot, chosen, []), await preflight(ports.rpc, snapshot, chosen), null),
    answerServer,
    // One app closed from its row; the cleaning waits for the bar's Clean.
    closeApp: apps.closeApp,
    // Every app still in the way asked again (the bar's Close and clean, Try again).
    closeOpen: apps.closeOpen,
    // After closing apps from their rows: the cleaning starts (or what is left is asked).
    go: () => {
      const now = pending();
      return now === null ? Promise.resolve() : settle(go(now));
    },
    recheck,
    answerLocal,
    cancel: () => setPending(null),
  };
};

// The run whose asks show: the one the flow follows, else the newest one
// when it waits for the owner or stopped before it finished.
export interface AskedRun {
  readonly ref: string;
  // The run as the flow has it; null: read it.
  readonly run: ProgressRun | null;
  // Changes whenever the asks may have: read them again.
  readonly key: string;
}

interface Read {
  readonly ref: string;
  readonly run: RunView | null;
  readonly listed: ReadonlyArray<Ask> | null;
}

const readAsks = async (
  rpc: AsksRpc,
  readRun: (ref: string) => Promise<RunView | null>,
  asked: AskedRun,
): Promise<Read> => {
  const run = asked.run ?? (await readRun(asked.ref));
  try {
    return { ref: asked.ref, run, listed: (await rpc.listAsks({ run: asked.ref })).asks };
  } catch {
    return { ref: asked.ref, run, listed: null };
  }
};

// The run's asks, each with where its answer is; those the owner put away
// ("Not now") stay away until the run changes.
export const createRunAsks = (
  rpc: AsksRpc,
  readRun: (ref: string) => Promise<RunView | null>,
  asked: Accessor<AskedRun | null>,
) => {
  const read = createLoad(async () => {
    const now = untrack(asked);
    return now === null ? null : readAsks(rpc, readRun, now);
  }, "the run's asks");
  createEffect(
    on(
      () => asked()?.key,
      (key) => {
        if (key !== undefined) void read.refresh();
      },
    ),
  );
  const [phases, setPhases] = createSignal<ReadonlyMap<string, AskPhase>>(new Map());

  const asks = (): ReadonlyArray<AskEntry> => {
    const now = asked();
    const got = read.known();
    if (now === null || got === null || got === undefined || got.ref !== now.ref) return [];
    const run = now.run ?? got.run;
    return runAsksOf(run, got.listed).map((ask) => ({
      ask,
      phase: phases().get(ask.id) ?? OPEN,
    }));
  };

  return {
    asks,
    mark: (id: string, phase: AskPhase) => setPhases(new Map(phases()).set(id, phase)),
    // The run as read for its asks, when the flow does not have it.
    runOf: (ref: string) => {
      const got = read.known();
      return got?.ref === ref ? got.run : null;
    },
  };
};

export type Gate = ReturnType<typeof createGate>;
export type RunAsks = ReturnType<typeof createRunAsks>;
