// Cheap enough for a client to ask every minute.
import { Effect } from "effect";
import { type EpochSeconds, runRef } from "../domain/primitives.ts";
import type { RunStatus } from "../domain/runStatus.ts";
import { Lock } from "../system/Lock.ts";
import { Settings } from "../system/Settings.ts";
import { Store } from "../store/Store.ts";
import { freedBy } from "../text/describe.ts";
import { awaitingConsent, latestRun } from "./views.ts";

export interface StatusView {
  // Some process holds the lock: a run is planning or executing.
  readonly running: boolean;
  // The OpenCode session of each recent run, by session id.
  readonly sessions: Readonly<Record<string, string>>;
  // Where new run sessions go.
  readonly sessionDir: string;
  // The Disk panel's line in OpenCode's bottom bar shows (config.json `disk_strip`).
  readonly diskStrip: boolean;
  readonly latest: {
    readonly ref: string;
    readonly status: RunStatus;
    readonly createdAt: EpochSeconds;
    // Steps that wait for the owner's consent, and what they would free.
    readonly awaiting: number;
    readonly frees: number;
    // Of those, the steps the owner decided on; continuing the run acts on them.
    readonly decided: number;
    // config.json changed since the run was planned; its steps follow the new one.
    readonly configChanged: boolean;
  } | null;
}

const RECENT = 50;

export const status = Effect.gen(function* () {
  const running = yield* (yield* Lock).isHeld;
  const sessions = Object.fromEntries(
    (yield* (yield* Store).recentRuns(RECENT)).flatMap((run) =>
      run.session === null ? [] : [[run.session, runRef(run.id)]],
    ),
  );
  const { config } = yield* Settings;
  const { sessionDir, diskStrip } = config;
  const view = yield* latestRun;
  if (view === null) {
    return { running, sessions, sessionDir, diskStrip, latest: null } satisfies StatusView;
  }
  const waiting = view.status === "AwaitingConsent" ? awaitingConsent(view.steps) : [];
  return {
    running,
    sessions,
    sessionDir,
    diskStrip,
    latest: {
      ref: runRef(view.run.id),
      status: view.status,
      createdAt: view.run.createdAt,
      awaiting: waiting.length,
      frees: waiting.reduce((sum, step) => sum + freedBy(step.spec), 0),
      decided: waiting.filter((step) => step.state._tag === "Approved").length,
      configChanged: view.configDiff.length > 0,
    },
  } satisfies StatusView;
});
