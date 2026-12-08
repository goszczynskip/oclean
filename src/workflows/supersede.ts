// A keep or postpone decision stays on the superseded step: it was given, and never carried out.
// Laws: tests/oracles/supersede.oracle.test.ts (SU1)
import { Effect, Option } from "effect";
import { nowSeconds } from "../system/clock.ts";
import { Messenger } from "../system/Messenger.ts";
import { Store } from "../store/Store.ts";
import { AWAITING_OWNER } from "../domain/machine.ts";
import { supersededReason } from "../domain/runStatus.ts";
import type { EpochSeconds, RunId } from "../domain/primitives.ts";
import type { Step } from "../domain/step.ts";
import { type RunRecord, type RunScope, sameScope } from "../domain/records.ts";
import { supersededMessage } from "./messages.ts";

// An older run a newer one took over, with how many of its steps waited.
export interface Superseded {
  readonly run: RunRecord;
  readonly waiting: number;
}

// Invalidates an older run's waiting steps as superseded.
const invalidateWaiting = (
  run: RunRecord,
  steps: ReadonlyArray<Step>,
  takeover: { readonly reason: string; readonly at: EpochSeconds },
) =>
  Effect.gen(function* () {
    const store = yield* Store;
    yield* Effect.forEach(steps, (step) => store.move(step, { _tag: "invalidate", ...takeover }));
    return { run, waiting: steps.length } satisfies Superseded;
  });

// Invalidates the waiting steps of the older runs of `scope`, superseded by
// `newer`, and says which runs they were. Writes to the database only: run it
// under the lock, in the transaction that opens `newer`, before `newer` acts
// on anything.
export const supersedeOlder = (newer: RunId, scope: RunScope) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const waiting = (yield* store.stepsIn(AWAITING_OWNER)).filter((step) => step.runId < newer);
    const runIds = [...new Set(waiting.map((step) => step.runId))];
    const runs = yield* Effect.forEach(runIds, (id) => store.run(id));
    const older = runs.flatMap((found) =>
      Option.isSome(found) && sameScope(found.value.scope, scope) ? [found.value] : [],
    );
    const takeover = { reason: supersededReason(newer), at: yield* nowSeconds };
    return yield* Effect.forEach(older, (run) =>
      invalidateWaiting(
        run,
        waiting.filter((step) => step.runId === run.id),
        takeover,
      ),
    );
  });

// Tells each superseded run's session where its plan went. A session that
// cannot be reached does not stop the new run.
export const tellSuperseded = (newer: RunId, superseded: ReadonlyArray<Superseded>) =>
  Effect.forEach(superseded, ({ run, waiting }) => {
    const session = run.session;
    if (session === null) return Effect.void;
    const text = supersededMessage(run.id, newer, waiting);
    return Messenger.use((messenger) =>
      messenger.toSession(session, "Cleanup superseded", text),
    ).pipe(Effect.ignore);
  });
