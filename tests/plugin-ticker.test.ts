// The window's one poller: it checks only while some watcher is on screen,
// once per tick however many watch, backs off while nothing changes, and goes
// back to the fast pace on a change, a watcher coming into view or a poke.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import { createTicker } from "../plugin/src/gui/ticker.ts";

const FAST = 2000;
const SLOW = 10_000;

// Lets the check's promise settle; setImmediate is not mocked.
const settle = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

const advance = async (ms: number) => {
  vi.advanceTimersByTime(ms);
  await settle();
};

// A ticker whose check counts its calls and answers what `changes` says next.
const counting = (changes: () => boolean = () => false) => {
  let checks = 0;
  const ticker = createTicker({
    check: () => {
      checks += 1;
      return Promise.resolve(changes());
    },
    fastMs: FAST,
    slowMs: SLOW,
  });
  return { ticker, checks: () => checks };
};

describe("the shared ticker", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => vi.useRealTimers());

  test("checks nothing while no watcher is visible", async () => {
    const { ticker, checks } = counting();
    const hidden = ticker.subscribe(false);
    await advance(60_000);
    assert.equal(checks(), 0);
    assert.equal(ticker.pace(), null);
    hidden.close();
  });

  test("a watcher coming into view gets a check at once, then the fast pace", async () => {
    const { ticker, checks } = counting(() => true);
    const watcher = ticker.subscribe(false);
    watcher.show(true);
    await settle();
    assert.equal(checks(), 1);
    assert.equal(ticker.pace(), FAST);
    await advance(FAST);
    assert.equal(checks(), 2);
    watcher.close();
  });

  test("many visible watchers share one check per tick", async () => {
    const { ticker, checks } = counting(() => true);
    const watchers = [ticker.subscribe(), ticker.subscribe(), ticker.subscribe()];
    await settle();
    assert.equal(checks(), 1);
    await advance(FAST);
    assert.equal(checks(), 2);
    for (const watcher of watchers) watcher.close();
  });

  test("backs off from 2 s to 10 s while nothing changes, and a change resets it", async () => {
    let changed = false;
    const { ticker, checks } = counting(() => changed);
    const watcher = ticker.subscribe();
    await settle();
    const paces: Array<number | null> = [ticker.pace()];
    for (let tick = 0; tick < 4; tick += 1) {
      await advance(ticker.pace() ?? 0);
      paces.push(ticker.pace());
    }
    assert.deepEqual(paces, [4000, 8000, SLOW, SLOW, SLOW]);
    assert.equal(checks(), 5);
    changed = true;
    await advance(SLOW);
    assert.equal(ticker.pace(), FAST);
    watcher.close();
  });

  test("stops when the last visible watcher hides or leaves, and starts again", async () => {
    const { ticker, checks } = counting();
    const one = ticker.subscribe();
    const two = ticker.subscribe();
    await settle();
    one.show(false);
    assert.notEqual(ticker.pace(), null, "one is still on screen");
    two.close();
    assert.equal(ticker.pace(), null);
    const before = checks();
    await advance(60_000);
    assert.equal(checks(), before);
    one.show(true);
    await settle();
    assert.equal(checks(), before + 1);
    one.close();
    assert.equal(ticker.pace(), null);
  });

  test("another watcher coming into view brings the pace back to fast", async () => {
    const { ticker } = counting();
    const first = ticker.subscribe();
    await settle();
    await advance(ticker.pace() ?? 0);
    await advance(ticker.pace() ?? 0);
    assert.equal(ticker.pace(), SLOW);
    const second = ticker.subscribe();
    assert.equal(ticker.pace(), FAST);
    first.close();
    second.close();
  });

  test("a poke checks now; a hidden ticker ignores it", async () => {
    const { ticker, checks } = counting();
    const watcher = ticker.subscribe(false);
    ticker.poke();
    await settle();
    assert.equal(checks(), 0);
    watcher.show(true);
    await settle();
    await advance(ticker.pace() ?? 0);
    assert.equal(ticker.pace(), 8000);
    ticker.poke();
    await settle();
    assert.equal(checks(), 3);
    assert.equal(ticker.pace(), 4000);
    watcher.close();
  });

  test("a failing check counts as no change and keeps polling", async () => {
    let checks = 0;
    const ticker = createTicker({
      check: () => {
        checks += 1;
        return Promise.reject(new Error("server part away"));
      },
      fastMs: FAST,
      slowMs: SLOW,
    });
    const watcher = ticker.subscribe();
    await settle();
    await advance(ticker.pace() ?? 0);
    assert.equal(checks, 2);
    assert.equal(ticker.pace(), 8000);
    watcher.close();
  });

  test("a check that never settles counts as nothing changed by its deadline, and the polling goes on", async () => {
    let checks = 0;
    const ticker = createTicker({
      check: () => {
        checks += 1;
        // The first request is never answered (the host dropped it).
        return checks === 1 ? new Promise<boolean>(() => {}) : Promise.resolve(false);
      },
      fastMs: FAST,
      slowMs: SLOW,
      deadlineMs: 5000,
    });
    const watcher = ticker.subscribe(true);
    await settle();
    assert.equal(checks, 1);
    ticker.poke();
    await advance(4999);
    assert.equal(checks, 1, "nothing else is asked while the check may still answer");
    await advance(1);
    await advance(0);
    assert.equal(checks, 2, "the poke asked right after the deadline");
    await advance(SLOW);
    assert.ok(checks >= 3, "and the polling went on");
    watcher.close();
  });
});
