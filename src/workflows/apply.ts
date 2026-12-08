// A run from a measurement (fromMeasure.ts) is opened here too and runs nothing by itself.
// Laws: tests/oracles/fromMeasure.oracle.test.ts (F3)
import { Effect } from "effect";
import { nowSeconds } from "../system/clock.ts";
import { canonicalScope } from "../plan/projects.ts";
import { planSteps } from "../plan/drivers.ts";
import { recover, runStep } from "../run/drive.ts";
import { Lock } from "../system/Lock.ts";
import { Messenger } from "../system/Messenger.ts";
import { Settings } from "../system/Settings.ts";
import { Machine } from "../system/Machine.ts";
import { Store } from "../store/Store.ts";
import {
  type EpochSeconds,
  type MeasureSnapshotId,
  type RunId,
  runRef,
  type SessionId,
} from "../domain/primitives.ts";
import { tagTrace } from "../system/telemetry/trace.ts";
import type { PlannedStep } from "../domain/step.ts";
import type { RunScope } from "../domain/records.ts";
import {
  plannedMessage,
  reportMessage,
  sessionTitle,
  startedMessage,
  summaryLine,
} from "./messages.ts";
import { supersedeOlder, tellSuperseded } from "./supersede.ts";
import { awaitingConsent, viewRun } from "./views.ts";

// Where the run reports: nowhere, a session the caller names, or a new session
// of its own.
export type Report =
  | { readonly _tag: "Quiet" }
  | { readonly _tag: "Session"; readonly session: SessionId }
  | { readonly _tag: "NewSession" };

const sessionFor = (report: Report) =>
  Effect.gen(function* () {
    if (report._tag === "Quiet") return null;
    if (report._tag === "Session") return report.session;
    const { config } = yield* Settings;
    return yield* (yield* Messenger).createSession("Mac cleanup", config.sessionDir);
  });

// A message in the run's session; a session that cannot be reached does not
// stop the run.
const post = (session: SessionId | null, description: string, text: string, ask = false) =>
  session === null
    ? Effect.void
    : Messenger.use((messenger) => messenger.toSession(session, description, text, ask)).pipe(
        Effect.ignore,
      );

const execute = (runId: RunId) =>
  Effect.gen(function* () {
    const pending = (yield* (yield* Store).steps(runId)).filter(
      (step) => step.state._tag === "Pending",
    );
    yield* Effect.forEach(pending, runStep, { discard: true });
    return yield* viewRun(runId);
  });

export interface Opening {
  readonly createdAt: EpochSeconds;
  readonly scope: RunScope;
  readonly session: SessionId | null;
  readonly steps: ReadonlyArray<PlannedStep>;
  // The measurement the owner chose its steps in. Such a run runs nothing by
  // itself: every step waits for the owner, the automatic ones too.
  readonly snapshot?: MeasureSnapshotId;
}

// Stores the new run and its takeover of the older runs of its scope in one
// transaction: a failure leaves neither a half-made run nor a half-superseded
// one. The older runs' sessions hear of it once it is stored.
export const openRun = ({ createdAt, scope, session, steps, snapshot }: Opening) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const { file } = yield* Settings;
    const machine = yield* (yield* Machine).identity;
    const { runId, superseded } = yield* store.atomically(
      Effect.gen(function* () {
        // The run remembers the config it was planned on.
        const revision = yield* store.syncConfigRevision(file, createdAt);
        const created = yield* store.createRun({
          createdAt,
          scope,
          session,
          configRevisionId: revision.id,
          steps,
          machine,
          snapshot: snapshot ?? null,
        });
        return { runId: created, superseded: yield* supersedeOlder(created, scope) };
      }),
    );
    yield* tellSuperseded(runId, superseded);
    yield* tagTrace("oclean.run", runRef(runId));
    if (snapshot !== undefined) yield* tagTrace("oclean.measure", String(snapshot));
    return runId;
  });

// A new run over `scope`; it supersedes the older runs of the same scope
// only: their waiting steps are invalidated before the new run acts on
// anything. The run stores the scope's canonical key (a project by its main
// repository, a worktree by its root), so runs over one project named by
// different paths supersede each other.
export const applyNew = (given: RunScope, report: Report) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* (yield* Lock).acquire;
      const scope = yield* canonicalScope(given);
      const messenger = yield* Messenger;
      const session = yield* sessionFor(report);
      yield* post(session, "Cleanup started", startedMessage(scope));
      yield* recover;
      const planned = yield* planSteps({ scope, now: yield* nowSeconds });
      const createdAt = yield* nowSeconds;
      const runId = yield* openRun({ createdAt, scope, session, steps: planned.steps });
      if (session !== null) yield* messenger.rename(session, sessionTitle(createdAt));
      yield* post(session, "Cleanup plan", plannedMessage(planned.steps));
      const view = yield* execute(runId);
      // When something waits, the session's agent shows it to decide on.
      const waits = awaitingConsent(view.steps).length > 0;
      yield* post(session, "Cleanup report", reportMessage(view), waits);
      yield* messenger.notify("Mac cleanup", summaryLine(view));
      return { ...view, skipped: planned.skipped };
    }),
  );
