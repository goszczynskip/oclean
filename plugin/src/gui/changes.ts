// One feed for the whole window: one ticker asks the server part, only while a watcher is on
// screen, every 2 s while things move and up to every 10 s when nothing does.
import { type Accessor, createEffect, createSignal, onCleanup } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import { MacCleanup } from "../rpc.ts";
import { createTicker, type Ticker } from "./ticker.ts";

const FAST_MS = 2000;
const SLOW_MS = 10_000;

export interface Changes {
  readonly at: Accessor<number | null>;
  readonly configAt: Accessor<number | null>;
  readonly ticker: Ticker;
}

const createChanges = (client: Context["client"]): Changes => {
  const rpc = client.rpc(MacCleanup);
  const [at, setAt] = createSignal<number | null>(null);
  const [configAt, setConfigAt] = createSignal<number | null>(null);
  const check = async () => {
    const before = { at: at(), configAt: configAt() };
    const next = await rpc.changed({});
    setAt(next.at);
    setConfigAt(next.configAt);
    return before.at !== null && (before.at !== next.at || before.configAt !== next.configAt);
  };
  return { at, configAt, ticker: createTicker({ check, fastMs: FAST_MS, slowMs: SLOW_MS }) };
};

const byClient = new WeakMap<Context["client"], Changes>();

// The window's feed, watched by the calling component while `visible`.
export const watchChanges = (client: Context["client"], visible: Accessor<boolean>): Changes => {
  const changes = byClient.get(client) ?? createChanges(client);
  byClient.set(client, changes);
  const subscription = changes.ticker.subscribe(false);
  createEffect(() => subscription.show(visible()));
  onCleanup(subscription.close);
  return changes;
};
