import { Effect } from "effect";
import { measureItem, type MeasureItem } from "../domain/measureItem.ts";
import {
  type MeasuredConflict,
  type MeasuredOwner,
  ownerItemKey,
  type SkippedDriver,
} from "../domain/measureOwner.ts";
import type { PhaseId } from "../domain/measurePhase.ts";
import type { ActionAct, OwnerAction } from "../domain/ownerAction.ts";
import { Bytes } from "../domain/primitives.ts";
import { ALL } from "../domain/records.ts";
import { type ActionProposal, isDue, knownBytes } from "../engine/action.ts";
import { stepCategoryOfDriver } from "../engine/categories.ts";
import { ownerId } from "../engine/claim.ts";
import type { Driver, OwnedView } from "../engine/driver.ts";
import { projectFacts } from "../engine/drivers/repos/project.ts";
import type { ConflictView, Survey } from "../engine/engine.ts";
import { modeOf, preselectOf } from "../engine/modes.ts";
import { reclaimable } from "../engine/reclaim.ts";
import { Drivers } from "../engine/registry.ts";
import { toStep } from "../engine/stepBridge.ts";
import { Settings } from "../system/Settings.ts";
import { Store } from "../store/Store.ts";
import { human } from "../text/bytes.ts";
import { isHeld, isOn } from "./drivers.ts";
import { Surveyed } from "./surveyed.ts";
import { type Measured, nothingMeasured, type PlanContext } from "./types.ts";

const RESIDUAL = "residual";
const REPOS = "repos";

const categoryOfOwner = (drivers: ReadonlyArray<Driver>, driver: string) => {
  const found = drivers.find((one) => one.id === driver);
  return found === undefined ? stepCategoryOfDriver(driver) : found.category;
};

interface Judged {
  readonly planned: ReadonlyArray<ActionProposal>;
  readonly offered: ReadonlyArray<ActionProposal>;
}

const hintOf = (proposal: ActionProposal) =>
  proposal.effect._tag === "ReportOnly"
    ? { hint: proposal.effect.hint, open: proposal.effect.open }
    : { hint: null, open: null };

// What a run started from the measurement acts with; none for a report-only one.
const actOf = (proposal: ActionProposal): ActionAct | null => {
  const effect = proposal.effect;
  if (effect._tag === "ReportOnly") return null;
  const args =
    effect._tag === "ToolCommand"
      ? { argv: effect.argv, cwd: effect.cwd }
      : { paths: effect.paths };
  return {
    targets: proposal.targets,
    effect: args,
    guards: proposal.guards,
    consent: proposal.consent,
  };
};

// An action as the owner's row shows it (report-only ones too).
const actionOf = (proposal: ActionProposal): OwnerAction => ({
  id: proposal.id,
  kind: proposal.kind,
  mode: modeOf(proposal),
  alternativeOf: proposal.alternativeOf ?? null,
  preselect: preselectOf(proposal),
  risk: proposal.risk,
  regenerates: proposal.regenerates,
  frees: proposal.frees._tag === "Known" ? proposal.frees.bytes : null,
  why: proposal.why,
  details: proposal.details ?? null,
  effect: proposal.effect._tag,
  ...hintOf(proposal),
  node: proposal.node ?? null,
  due: isDue(proposal),
  facts: proposal.facts,
  act: actOf(proposal),
});

const ownerOf =
  (drivers: ReadonlyArray<Driver>, judged: Judged, found: Survey) =>
  (view: OwnedView): MeasuredOwner => {
    const proposals = found.proposals;
    const nodes =
      found.graphs.find((one) => ownerId(one.owner) === ownerId(view.owner))?.nodes ?? [];
    const mine = (list: ReadonlyArray<ActionProposal>) =>
      list.filter((proposal) => ownerId(proposal.owner) === ownerId(view.owner));
    const now = reclaimable(mine(judged.planned), nodes);
    const all = reclaimable(mine(judged.offered), nodes);
    return {
      driver: view.owner.driver,
      key: view.owner.key,
      label: view.owner.label,
      category: categoryOfOwner(drivers, view.owner.driver),
      claims: view.claims.map(({ claim, own }) => ({
        path: claim.path,
        facet: claim.facet,
        bytes: Bytes.make(own.bytes),
        unreadable: own.unreadable.length > 0,
        node: claim.node ?? null,
      })),
      complete: view.total.complete,
      reclaimableBytes: Bytes.make(now),
      potentialBytes: Bytes.make(Math.max(0, all - now)),
      actions: mine(proposals).map((proposal) => actionOf(proposal)),
      nodes,
    };
  };

const conflictOf = (view: ConflictView): MeasuredConflict => ({
  path: view.conflict.path,
  bytes: view.sized?._tag === "Measured" ? view.sized.bytes : null,
  decided: view.conflict.decided,
  candidates: view.options.map(({ claim, proposals }) => ({
    driver: claim.owner.driver,
    key: claim.owner.key,
    label: claim.owner.label,
    actions: proposals.map((proposal) => ({
      kind: proposal.kind,
      risk: proposal.risk,
      frees: proposal.frees._tag === "Known" ? proposal.frees.bytes : null,
      why: proposal.why,
    })),
  })),
});

const factBytes = (proposal: ActionProposal) => {
  const facts = proposal.facts;
  if (typeof facts !== "object" || facts === null || !("bytes" in facts)) return 0;
  return typeof facts.bytes === "number" ? facts.bytes : 0;
};

// The residual's biggest unclaimed folders, its items.
const candidateItems = (found: Survey): ReadonlyArray<MeasureItem> =>
  found.proposals
    .filter(
      (proposal) => proposal.owner.driver === RESIDUAL && proposal.effect._tag === "ReportOnly",
    )
    .map((proposal) =>
      measureItem({
        category: "Unknown",
        key: proposal.targets[0],
        label: proposal.targets[0],
        path: proposal.targets[0],
        bytes: factBytes(proposal) || knownBytes(proposal.frees),
        detail: "no driver knows this folder yet",
      }),
    );

// What drivers measured inside their owners, in words, by item key.
const breakdownWords = (found: Survey): ReadonlyMap<string, string> =>
  new Map(
    found.breakdowns.map(({ owner, breakdowns }) => [
      ownerItemKey({ driver: owner.driver, key: owner.key }),
      breakdowns
        .flatMap((one) => one.parts)
        .map((part) => `${part.label} ${human(part.bytes)}`)
        .join(" · "),
    ]),
  );

// Owners that hold bytes of this disk: not another filesystem's.
const onThisDisk = (view: OwnedView) =>
  view.claims.some(({ claim }) => claim.boundary !== "Exclude");

// Each project the repos driver owns, as the Projects view lists it.
const projectsOf = (found: Survey) =>
  Effect.forEach(
    found.owned.filter((view) => view.owner.driver === REPOS),
    (view) => projectFacts(view, found.proposals),
  );

const measureSurvey = (context: PlanContext) =>
  Effect.gen(function* () {
    const found = yield* (yield* Surveyed).survey(ALL);
    const { all } = yield* Drivers;
    const { config } = yield* Settings;
    const holds = yield* (yield* Store).activeHolds(context.now);
    // What a run plans: due, not held (what is only offered is the owner's
    // to start, not what a run frees).
    const offered = found.proposals.filter(
      (proposal) => toStep(proposal) !== null && !isHeld(holds, proposal) && isDue(proposal),
    );
    const judged = { planned: offered.filter((one) => isOn(config, one)), offered };
    const skippedDrivers: ReadonlyArray<SkippedDriver> = found.skipped;
    return {
      entries: [],
      projects: yield* projectsOf(found),
      items: [],
      survey: {
        owners: found.owned.filter(onThisDisk).map(ownerOf(all, judged, found)),
        breakdowns: breakdownWords(found),
        candidates: candidateItems(found),
        conflicts: found.conflicts.map(conflictOf),
        skippedDrivers,
      },
    } satisfies Measured;
  });

// A measurement phase measured: the drivers measure in the survey phase; the
// volume phase is the disk's own (workflows/measurePhases.ts).
export const measurePhase = (phase: PhaseId, context: PlanContext) =>
  phase === "survey" ? measureSurvey(context) : Effect.succeed(nothingMeasured);
