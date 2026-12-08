import { Effect } from "effect";
import { nowSeconds } from "../system/clock.ts";
import type { Skipped } from "../plan/types.ts";
import { canonicalScope } from "../plan/projects.ts";
import { planSteps } from "../plan/drivers.ts";
import { Machine } from "../system/Machine.ts";
import { Store } from "../store/Store.ts";
import type { MachineIdentity } from "../domain/machineIdentity.ts";
import type { AppSighting, HoldRecord, RunScope } from "../domain/records.ts";
import type { PlannedStep } from "../domain/step.ts";
import { unusedApps } from "./apps.ts";
import { latestRunOf, type RunView } from "./views.ts";

export interface ScanView {
  readonly planned: ReadonlyArray<PlannedStep>;
  readonly skipped: ReadonlyArray<Skipped>;
  readonly openRun: RunView | null;
  readonly holds: ReadonlyArray<HoldRecord>;
  readonly apps: ReadonlyArray<AppSighting>;
  // The machine scanned: the root of every step's graph.
  readonly machine: MachineIdentity;
}

export const scan = (given: RunScope) =>
  Effect.gen(function* () {
    const now = yield* nowSeconds;
    const scope = yield* canonicalScope(given);
    const planned = yield* planSteps({ scope, now });
    // Apps kept in config.json or with a hold are left out, as a run would.
    const apps = scope._tag === "All" ? yield* unusedApps : [];
    return {
      planned: planned.steps,
      skipped: planned.skipped,
      openRun: yield* latestRunOf(scope),
      holds: yield* (yield* Store).activeHolds(now),
      apps,
      machine: yield* (yield* Machine).identity,
    } satisfies ScanView;
  });
