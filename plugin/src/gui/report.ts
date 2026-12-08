// What goes wrong in the window is written to the local diagnostics by the server part
// (`reportError`, plugin/src/diagnostics.ts): a read that failed (loadState.ts) and an error thrown
// from the plugin's own code. Nothing is sent anywhere else. Reporting never fails the caller: a
// report that cannot be delivered is dropped; the same failure is not reported again for 10 min.
import type { Context } from "@opencode/plugin/gui";
import { MacCleanup } from "../rpc.ts";
import { messageOf } from "./words.ts";

type Send = (report: {
  readonly where: string;
  readonly message: string;
  readonly stack: string | null;
}) => Promise<unknown>;

let send: Send | null = null;

const stackOf = (error: unknown) =>
  error instanceof Error && typeof error.stack === "string" ? error.stack : null;

// A read polled every few seconds that keeps failing the same way is reported once in a while,
// not each time.
const AGAIN_AFTER_MS = 10 * 60_000;
const reported = new Map<string, number>();

export const reportError = (where: string, error: unknown) => {
  const message = messageOf(error);
  const key = `${where}\n${message}`;
  const now = Date.now();
  if (now - (reported.get(key) ?? Number.NEGATIVE_INFINITY) < AGAIN_AFTER_MS) return;
  reported.set(key, now);
  send?.({ where, message, stack: stackOf(error) }).catch(() => null);
};

// An error event is the plugin's when its stack runs through the plugin's bundle.
const ours = (bundle: string, error: unknown) => stackOf(error)?.includes(bundle) === true;

// Reports through this window's server part from now on, and the plugin's uncaught errors too.
export const installReporter = (client: Context["client"], bundle: string) => {
  const rpc = client.rpc(MacCleanup);
  send = (report) => rpc.reportError(report);
  if (typeof window === "undefined") return;
  window.addEventListener("error", (event) => {
    if (ours(bundle, event.error)) reportError("uncaught", event.error);
  });
  window.addEventListener("unhandledrejection", (event) => {
    if (ours(bundle, event.reason)) reportError("unhandled rejection", event.reason);
  });
};
