// The header asks every minute in every worktree session and each answer is a scan (git, and gh),
// so answers are kept a while and forgotten once a clean ran. `/clean` and the agent's tool ask the
// CLI directly, never this cache.
import { Clock, Effect } from "effect";
import type { PrPreview } from "../rpc.ts";
import type { Jobs } from "./jobs.ts";
import { cleanSession, type PrPorts, previewIn } from "./prClean.ts";

export const PR_STATUS_TTL_MILLIS = 30_000;

interface Entry {
  readonly at: number;
  readonly preview: PrPreview | null;
}

export const makePrStatusCache = (jobs: Jobs, ttlMillis = PR_STATUS_TTL_MILLIS) => {
  const entries = new Map<string, Entry>();

  const look = (ports: PrPorts, directory: string) =>
    Effect.gen(function* () {
      const preview = yield* previewIn(ports, directory);
      entries.set(directory, { at: yield* Clock.currentTimeMillis, preview });
    });

  const status = (ports: PrPorts, sessionID: string) =>
    Effect.gen(function* () {
      const { directory } = yield* ports.session(sessionID);
      const now = yield* Clock.currentTimeMillis;
      const found = entries.get(directory);
      if (found !== undefined && now - found.at < ttlMillis) return found.preview;
      yield* jobs.start(`prStatus:${directory}`, look(ports, directory));
      return entries.get(directory)?.preview ?? null;
    });

  const clean = (ports: PrPorts, sessionID: string, fingerprint: string) =>
    cleanSession(ports, sessionID, fingerprint).pipe(
      Effect.ensuring(Effect.sync(() => entries.clear())),
    );
  return { status, clean };
};

export type PrStatusCache = ReturnType<typeof makePrStatusCache>;
