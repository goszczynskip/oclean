// Only while the window's page is shown: a hidden or minimised window asks nothing, and asks at once
// when it shows again. One feed per window. The status is a Load (load.ts): a failed read keeps
// the status known before it, and "there is no config" is only ever the CLI's own answer.
import { createEffect, onCleanup } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import { MacCleanup } from "../rpc.ts";
import { createLoad } from "./loadState.ts";
import { createTicker } from "./ticker.ts";
import { pageShown } from "./visibility.ts";

const IDLE_MS = 60_000;
const RUNNING_MS = 4000;

export const createStatusFeed = (client: Context["client"]) => {
  const rpc = client.rpc(MacCleanup);
  // Known null: there is no config file yet.
  const status = createLoad(() => rpc.status({}), "the status");

  // A running cleanup keeps the pace fast.
  const check = async () => {
    await status.refresh();
    return status.known()?.running === true;
  };

  const ticker = createTicker({ check, fastMs: RUNNING_MS, slowMs: IDLE_MS });
  const subscription = ticker.subscribe(false);
  createEffect(() => subscription.show(pageShown()));
  onCleanup(subscription.close);

  // Asks now, after the owner started or decided something.
  return { status: status.load, known: status.known, refresh: () => ticker.poke() };
};

export type StatusFeed = ReturnType<typeof createStatusFeed>;
