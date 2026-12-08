// A guard that cannot tell is no blocker here: verify stops the step with "could not tell".
// What runs this program (the host) is never a blocker: an action it is in the way of is withheld
// with the reason, as the run's verify skips it.
import { Effect } from "effect";
import { type Blocker, simulatorBlocker } from "../domain/blocker.ts";
import type { Guard } from "./guard.ts";
import {
  GuardProbes,
  type GuardProbesApi,
  hostHit,
  hostReason,
  processBlocker,
  processHits,
} from "./guardEval.ts";

type NotRunning = Extract<Guard, { _tag: "ProcessNotRunning" }>;

// What is in the way of one action: what the owner can deal with, or why it cannot run from here.
export type InTheWay =
  | { readonly _tag: "Blockers"; readonly blockers: ReadonlyArray<Blocker> }
  | { readonly _tag: "Withheld"; readonly reason: string };

const distinct = (blockers: ReadonlyArray<Blocker>) => [
  ...new Map(blockers.map((blocker) => [blocker.id, blocker])).values(),
];

const running = (probes: GuardProbesApi, guards: ReadonlyArray<NotRunning>) =>
  Effect.gen(function* () {
    if (guards.length === 0) return { host: null, blockers: [] };
    const table = yield* probes.processes;
    if (table === null) return { host: null, blockers: [] };
    const hits = guards.flatMap((guard) => processHits(guard, table));
    const host = hostHit(hits);
    if (host !== null) return { host, blockers: [] };
    const found = yield* Effect.forEach(hits, (hit) => processBlocker(probes, hit));
    return { host, blockers: found.flatMap((one) => (one === null ? [] : [one])) };
  });

const booted = (probes: GuardProbesApi, guards: ReadonlyArray<Guard>) =>
  Effect.gen(function* () {
    if (!guards.some((guard) => guard._tag === "NoBootedSimulator")) return [];
    const count = yield* probes.bootedSimulators;
    return count === null || count === 0 ? [] : [simulatorBlocker(count)];
  });

// The blockers of one action's guards, each once; or, when the host is in its way, the reason
// it is withheld.
export const blockersOf = (guards: ReadonlyArray<Guard>) =>
  Effect.gen(function* () {
    const probes = yield* GuardProbes;
    const notRunning = guards.filter(
      (guard): guard is NotRunning => guard._tag === "ProcessNotRunning",
    );
    const apps = yield* running(probes, notRunning);
    if (apps.host !== null) {
      return { _tag: "Withheld", reason: hostReason(apps.host) } satisfies InTheWay;
    }
    const simulators = yield* booted(probes, guards);
    return {
      _tag: "Blockers",
      blockers: distinct([...apps.blockers, ...simulators]),
    } satisfies InTheWay;
  });
