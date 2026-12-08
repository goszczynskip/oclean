// The engine's spans: each driver call (`driver docker discover`, `… propose` per owner, `… verify`,
// `… execute`) and each guard a step checks (`guard ProcessNotRunning`), with the guards that
// stopped it counted by kind (system/telemetry/metrics.ts).
import { Effect } from "effect";
import { count, METRICS } from "../system/telemetry/metrics.ts";
import type { Driver, OwnedView } from "./driver.ts";
import type { Guard, Probe } from "./guard.ts";
import type { WalkerApi } from "./walker.ts";

const span = (name: string, attributes: Readonly<Record<string, unknown>>) =>
  Effect.withSpan(name, { attributes }, { captureStackTrace: false });

export const tracedGuard = <E, R>(guard: Guard, probe: Effect.Effect<Probe, E, R>) =>
  probe.pipe(
    Effect.tap((found) =>
      found._tag === "Pass"
        ? Effect.void
        : Effect.andThen(
            Effect.annotateCurrentSpan({ probe: found._tag, reason: found.reason }),
            count(METRICS.guardStop, { guard: guard._tag, probe: found._tag }),
          ),
    ),
    span(`guard ${guard._tag}`, {}),
  );

const ownerOf = (owned: OwnedView) => ({ owner: owned.owner.key });

// The same driver, each of its calls in a span of its own.
export const tracedDriver = (driver: Driver): Driver => {
  const named = (what: string, attributes: Readonly<Record<string, unknown>> = {}) =>
    span(`driver ${driver.id} ${what}`, { driver: driver.id, ...attributes });
  const { measure, graph } = driver;
  return {
    ...driver,
    availability: driver.availability.pipe(named("availability")),
    discover: (context) => driver.discover(context).pipe(named("discover")),
    propose: (owned, context) =>
      driver.propose(owned, context).pipe(named("propose", ownerOf(owned))),
    verify: (action, context) =>
      driver.verify(action, context).pipe(named("verify", { action: action.kind })),
    execute: (action, context) =>
      driver.execute(action, context).pipe(named("execute", { action: action.kind })),
    ...(measure === undefined
      ? {}
      : { measure: (owned) => measure(owned).pipe(named("measure", ownerOf(owned))) }),
    ...(graph === undefined
      ? {}
      : {
          graph: (owned, context) => graph(owned, context).pipe(named("graph", ownerOf(owned))),
        }),
  };
};

// The walker, each walk in a span: where a survey spends most of its time.
export const tracedWalker = (walker: WalkerApi): WalkerApi => ({
  size: (paths) => walker.size(paths).pipe(span("walker size", { paths: paths.length })),
  largest: (root, depth, limit) =>
    walker.largest(root, depth, limit).pipe(span("walker largest", { root, depth })),
});
