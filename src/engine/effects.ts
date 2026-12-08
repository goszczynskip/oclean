// A driver adds its own re-check on top; it never reimplements these.
import { Effect, Match, Schema } from "effect";
import { noOutcome, type StepOutcome } from "../domain/step.ts";
import type { ActionProposal } from "./action.ts";
import { type Driver, DriverError } from "./driver.ts";
import { type Verdict, decide, stop } from "./guard.ts";
import { evaluate, type GuardContext } from "./guardEval.ts";
import { Host } from "./host.ts";
import { type TrashOutcome, trashFailed, trashNote } from "./trash.ts";
import type { DriverId } from "./ids.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import { disposalOf } from "./disposal.ts";
import { tracedGuard } from "./traced.ts";

const failed = (driver: DriverId) => (cause: { readonly message: string }) =>
  new DriverError({ driver, message: cause.message });

// A stored step's facts, decoded once (lint local/facts-decoded-once): by the schema the driver
// declares for the step's kind, refusing a kind it does not declare; or, given `schema`, into the
// part of them the caller reads, typed. A driver module its own driver imports passes its id.
type FactsOwner = DriverId | Pick<Driver, "id" | "actions">;

export function decodeFacts(
  owner: Pick<Driver, "id" | "actions">,
  action: ActionProposal,
): Effect.Effect<unknown, DriverError>;
export function decodeFacts<A, I>(
  owner: FactsOwner,
  action: ActionProposal,
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, DriverError>;
export function decodeFacts<A, I>(
  owner: FactsOwner,
  action: ActionProposal,
  schema?: Schema.Codec<A, I>,
): Effect.Effect<unknown, DriverError> {
  const id = typeof owner === "string" ? owner : owner.id;
  const declared = typeof owner === "string" ? schema : owner.actions.get(action.kind);
  if (declared === undefined) {
    return Effect.fail(new DriverError({ driver: id, message: `unknown kind ${action.kind}` }));
  }
  return Schema.decodeUnknownEffect(schema ?? declared)(action.facts).pipe(
    Effect.mapError(failed(id)),
  );
}

// The same, where no effect can run (a graph's label); none when they do not decode.
export const decodeFactsOption = <A, I>(action: ActionProposal, schema: Schema.Codec<A, I>) =>
  Schema.decodeUnknownOption(schema)(action.facts);

// The guards, then the driver's own re-check (null when the facts still hold).
export const verifyWith = <R>(
  action: ActionProposal,
  context: GuardContext,
  recheck: Effect.Effect<string | null, DriverError, R>,
) =>
  Effect.gen(function* () {
    const probes = yield* Effect.forEach(action.guards, (guard) =>
      tracedGuard(guard, evaluate(guard, context)),
    );
    const verdict: Verdict = decide(probes);
    const changed = yield* recheck;
    if (changed === null) return verdict;
    const earlier = verdict._tag === "Stop" ? verdict.reasons : [];
    const blockers = verdict._tag === "Stop" ? (verdict.blockers ?? []) : [];
    return stop([...earlier, changed], blockers);
  });

// What the Trash (or a deletion) did: a step whose every path it refused failed; one that moved
// some, or found them gone already, is done, says the rest, and where the Trash put what it took.
export const trashed = (outcome: TrashOutcome) =>
  trashFailed(outcome)
    ? Effect.fail({ message: trashNote(outcome) ?? "the Trash refused every path" })
    : Effect.succeed<StepOutcome>({
        freed: null,
        note: trashNote(outcome),
        ...(outcome.into.length === 0 ? {} : { trashed: outcome.into }),
      });

// A Trash effect's paths, deleted outright or moved to the Trash by what comes back of them
// (disposal.ts).
export const disposeOf = (
  driver: DriverId,
  action: ActionProposal,
  paths: ReadonlyArray<AbsolutePath>,
) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const outcome =
      disposalOf(driver, action) === "Delete"
        ? yield* host.remove(paths)
        : yield* host.trash(paths);
    return yield* trashed(outcome);
  });

// Carries out the effect. ReportOnly never becomes a step; reaching here is a bug.
export const executeEffect = (driver: DriverId, action: ActionProposal) =>
  Effect.gen(function* () {
    const host = yield* Host;
    return yield* Match.valueTags(action.effect, {
      Trash: ({ paths }) => disposeOf(driver, action, paths),
      ToolCommand: ({ argv: [command, ...args], cwd }) =>
        host
          .run([command, ...args], cwd ?? undefined)
          .pipe(Effect.map((said): StepOutcome => ({ freed: null, note: said.trim() || null }))),
      // brctl refuses to run as root; one path at a time.
      Evict: ({ paths }) =>
        Effect.forEach(paths, (path) => host.run(["brctl", "evict", path])).pipe(
          Effect.as(noOutcome),
        ),
      ReportOnly: () => Effect.fail({ message: "a report-only action has nothing to execute" }),
    }).pipe(Effect.mapError(failed(driver)));
  });
