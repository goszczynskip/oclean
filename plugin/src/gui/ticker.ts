// Plain timers, no DOM and no Solid, so the window's code decides what visible means.
export interface TickerOptions {
  // Asks whether something changed; true keeps the pace fast. A failure counts
  // as nothing changed: the next check tries again.
  readonly check: () => Promise<boolean>;
  readonly fastMs: number;
  readonly slowMs: number;
  // A check not settled by then counts as nothing changed, and the ticker
  // goes on: a request the host never answers must not stop the polling.
  readonly deadlineMs?: number;
}

const DEADLINE_MS = 20_000;

export class DeadlinePassed extends Error {}

// The promise's outcome, or a DeadlinePassed failure after `ms` (the promise
// may still settle later; whoever reads its answer drops it if it is older).
export const withDeadline = async <A>(promise: Promise<A>, ms: number): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new DeadlinePassed(`no answer within ${ms / 1000} s`)), ms);
  });
  try {
    return await Promise.race([promise, passed]);
  } finally {
    clearTimeout(timer);
  }
};

export interface Subscription {
  // The watcher is on screen, or not any more.
  readonly show: (visible: boolean) => void;
  readonly close: () => void;
}

export interface Ticker {
  readonly subscribe: (visible?: boolean) => Subscription;
  // Checks now and goes back to the fast pace (after the owner acted).
  readonly poke: () => void;
  // How long the next check waits; null while stopped. For tests.
  readonly pace: () => number | null;
}

export const createTicker = (options: TickerOptions): Ticker => {
  const visible = new Map<symbol, boolean>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let interval = options.fastMs;
  let inFlight = false;
  let again = false;

  const wanted = () => [...visible.values()].some(Boolean);

  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  const schedule = () => {
    stop();
    if (wanted()) timer = setTimeout(() => void tick(), interval);
  };

  const tick = async () => {
    if (inFlight) {
      again = true;
      return;
    }
    stop();
    inFlight = true;
    const changed = await withDeadline(options.check(), options.deadlineMs ?? DEADLINE_MS).catch(
      () => false,
    );
    inFlight = false;
    interval = changed ? options.fastMs : Math.min(interval * 2, options.slowMs);
    if (again) {
      again = false;
      interval = options.fastMs;
      void tick();
      return;
    }
    schedule();
  };

  // Something wants a fresh look: check at once, then at the fast pace.
  const now = () => {
    interval = options.fastMs;
    if (wanted()) void tick();
  };

  const subscribe = (initially = true): Subscription => {
    const key = Symbol("watcher");
    const show = (next: boolean) => {
      const anyBefore = wanted();
      const was = visible.get(key) === true;
      visible.set(key, next);
      if (!wanted()) return stop();
      if (!next || was) return;
      if (!anyBefore) return now();
      // One more on screen: back to the fast pace.
      interval = options.fastMs;
      if (!inFlight) schedule();
    };
    show(initially);
    return {
      show,
      close: () => {
        visible.delete(key);
        if (!wanted()) stop();
      },
    };
  };

  return {
    subscribe,
    poke: now,
    pace: () => (timer === undefined ? null : interval),
  };
};
