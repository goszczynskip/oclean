// Reads only. A run over a project or worktree plans only what the repos drivers propose: they know
// the scope; the others look at the whole machine.
// Laws: tests/oracles/ownership.oracle.test.ts (O3: an equal tie is never planned)
import { Places } from "../system/Places.ts";
import { Effect } from "effect";
import type { Config } from "../domain/config.ts";
import { actionKey } from "../domain/keepTarget.ts";
import { ALL, type HoldRecord, isKeyHeld, type RunScope } from "../domain/records.ts";
import type { PlannedStep } from "../domain/step.ts";
import { type ActionProposal, isDue } from "../engine/action.ts";
import type { ConflictView, Survey } from "../engine/engine.ts";
import { toStep } from "../engine/stepBridge.ts";
import { switchedOn } from "../engine/switches.ts";
import { Settings } from "../system/Settings.ts";
import { Store } from "../store/Store.ts";
import { canonicalScope } from "./projects.ts";
import { Surveyed } from "./surveyed.ts";
import type { PlanContext, Planned, Skipped } from "./types.ts";

export const isHeld = (holds: ReadonlyArray<HoldRecord>, proposal: ActionProposal) =>
  isKeyHeld(holds, "Action", actionKey({ ...proposal, driver: proposal.owner.driver }));

export const isOn = (config: Config, proposal: ActionProposal) =>
  switchedOn(config.sources, proposal.owner.driver, proposal.kind);

const undecided = (conflicts: ReadonlyArray<ConflictView>): ReadonlyArray<Skipped> =>
  conflicts
    .filter(({ conflict }) => conflict.decided === null)
    .map(({ conflict }) => ({
      path: conflict.path,
      reason:
        "needs your decision: which driver should handle this path " +
        `(${conflict.candidates.map((claim) => claim.owner.driver).join(" or ")})`,
    }));

// The drivers that limit what they propose to a run's scope.
const SCOPED: ReadonlySet<string> = new Set(["repos", "archives"]);

const inScope = (scope: RunScope) => (proposal: ActionProposal) =>
  scope._tag === "All" || SCOPED.has(proposal.owner.driver);

// The daily run keeps its own policy, not the panel's stops: every due action
// of an enabled source (engine/stops.ts says how that relates to the Safe
// stop). What is offered but not due is only ever chosen in a measurement.
export const plannedFrom = (
  found: Survey,
  config: Config,
  holds: ReadonlyArray<HoldRecord>,
  scope: RunScope = ALL,
): Planned => {
  const proposals = found.proposals.filter(inScope(scope)).filter((proposal) => isDue(proposal));
  const held = proposals.filter((proposal) => isHeld(holds, proposal));
  const steps = proposals
    .filter((proposal) => isOn(config, proposal) && !isHeld(holds, proposal))
    .flatMap((proposal): ReadonlyArray<PlannedStep> => {
      const step = toStep(proposal);
      return step === null ? [] : [step];
    });
  return {
    steps,
    skipped: [
      ...held.map((proposal) => ({ path: proposal.targets[0], reason: "it is kept" })),
      ...found.refused
        .filter(({ proposal }) => inScope(scope)(proposal))
        .map(({ proposal, reason }) => ({ path: proposal.targets[0], reason })),
      ...(scope._tag === "All" ? undecided(found.conflicts) : []),
    ],
  };
};

// The steps of every driver's proposals (each proposal has its own switch),
// over the run's scope.
export const planSteps = (given: PlanContext) =>
  Effect.gen(function* () {
    const scope = yield* canonicalScope(given.scope);
    const found = yield* (yield* Surveyed).survey(scope);
    const { config } = yield* Settings;
    const holds = yield* (yield* Store).activeHolds(given.now);
    const planned = plannedFrom(found, config, holds, scope);
    // Where no walk went, or what could not be read (system/Places.ts).
    const places = yield* (yield* Places).skipped;
    return { ...planned, skipped: [...planned.skipped, ...places] } satisfies Planned;
  });
