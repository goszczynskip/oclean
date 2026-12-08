// One survey per process and scope, shared by planning and measuring.
//
// Ownership for verifying steps is read at most once per OWNERSHIP_MS (discovering took ~5 s, once
// per step). Within that time a step's driver still re-checks its facts and its guards probe afresh;
// only a new claim inside a target (another owner moving into a cache folder within the minute)
// would go unseen.
import { Clock, Context, Effect, Layer } from "effect";
import { EpochSeconds } from "../domain/primitives.ts";
import { AppInventory } from "../engine/drivers/appFootprint/inventory.ts";
import { currentOwnership, type Survey, survey } from "../engine/engine.ts";
import type { OwnershipMap } from "../engine/ownership.ts";
import { ReposEnv } from "../engine/drivers/repos/env.ts";
import { CloudEvictor } from "../engine/evictor.ts";
import { Host } from "../engine/host.ts";
import { Drivers } from "../engine/registry.ts";
import { pathRules } from "../engine/rules/pathRules.ts";
import { Walker } from "../engine/walker.ts";
import { Place, realOf } from "../system/Place.ts";
import type { Places } from "../system/Places.ts";
import { Settings } from "../system/Settings.ts";
import { once } from "../system/once.ts";
import type { RunScope } from "../domain/records.ts";

export interface SurveyedApi {
  readonly survey: (scope: RunScope) => Effect.Effect<Survey>;
  readonly ownership: (scope: RunScope) => Effect.Effect<OwnershipMap>;
}

export const OWNERSHIP_MS = 60_000;

type Machine = Drivers | Walker | Host | AppInventory | ReposEnv | CloudEvictor | Places;

interface Known {
  readonly at: number;
  readonly map: OwnershipMap;
}

// The map of a scope, discovered again once older than OWNERSHIP_MS.
export const freshOwnership = (discover: (scope: RunScope) => Effect.Effect<OwnershipMap>) => {
  const known = new Map<string, Known>();
  return (scope: RunScope) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const earlier = known.get(scopeKey(scope));
      if (earlier !== undefined && now - earlier.at < OWNERSHIP_MS) return earlier.map;
      const map = yield* discover(scope);
      known.set(scopeKey(scope), { at: now, map });
      return map;
    });
};

// What runs this cleanup (domain/running.ts): the Place's parts and the config file it reads.
export const runningNow = Effect.gen(function* () {
  const { running } = yield* Place;
  const { path } = yield* Settings;
  return [...running, { path: realOf(path), of: "cleanup" } as const];
});

export const scopeKey = (scope: RunScope) =>
  scope._tag === "All" ? "All" : `${scope._tag}:${scope.path}`;

export class Surveyed extends Context.Service<Surveyed, SurveyedApi>()(
  "mac-cleanup/plan/Surveyed",
) {
  static readonly layer = Layer.effect(
    Surveyed,
    Effect.gen(function* () {
      const { config } = yield* Settings;
      const { home } = yield* Place;
      const running = yield* runningNow;
      const machine = yield* Effect.context<Machine>();
      const now = EpochSeconds.make(Math.floor((yield* Clock.currentTimeMillis) / 1000));
      const asked = once<Survey, never>();
      const context = (scope: RunScope) => ({
        now,
        home,
        running,
        rules: pathRules,
        scope,
        config,
      });
      // The machine's services, under the caller's context (its span: what runs here is its child).
      const onMachine = <A, E>(effect: Effect.Effect<A, E, Machine>) =>
        Effect.updateContext(effect, (caller: Context.Context<never>) =>
          Context.merge(machine, caller),
        );
      return {
        ownership: freshOwnership((scope) =>
          onMachine(currentOwnership(context(scope), config.ownership)),
        ),
        survey: (scope) =>
          asked(scopeKey(scope), onMachine(survey(context(scope), config.ownership))),
      };
    }),
  );
}
