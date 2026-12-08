// Read-only. A driver that fails is reported and left out; the others go on.
// Laws: tests/oracles/ownership.oracle.test.ts (O1–O4), tests/oracles/refusal.oracle.test.ts (R1)
import { Effect } from "effect";
import { isAtOrUnder } from "../domain/paths.ts";
import type { ActionProposal } from "./action.ts";
import type { Sheltered } from "./protection.ts";
import { refusal } from "./refusal.ts";
import { covers } from "../domain/scan.ts";
import { Places, type PlacesApi, walkingAs } from "../system/Places.ts";
import type { Where } from "./refusal.ts";
import { withMedium } from "./mediumGuard.ts";
import { type Claim, ownerId, type OwnerRef } from "./claim.ts";
import type { Breakdown, Driver, OwnedView, SurveyContext } from "./driver.ts";
import {
  addTallies,
  type Conflict,
  emptyTally,
  type OwnershipDecisions,
  type OwnershipMap,
  ownTallies,
  resolveOwnership,
  type Tally,
} from "./ownership.ts";
import { type OwnerNode, settleNodes } from "./graph.ts";
import { withModes } from "./modes.ts";
import { Drivers } from "./registry.ts";
import { reasonUnavailable } from "../strategy/availability.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import { type Sized, Walker } from "./walker.ts";

// A contested path, with what each candidate driver would do with it if it
// were given the path; the owner chooses (config.json `ownership`).
export interface ConflictView {
  readonly conflict: Conflict;
  readonly sized: Sized | undefined;
  readonly options: ReadonlyArray<{
    readonly claim: Claim;
    readonly proposals: ReadonlyArray<ActionProposal>;
  }>;
}

export interface Survey {
  readonly map: OwnershipMap;
  // What drivers measured beyond the walker (Docker's images in its VM disk).
  readonly breakdowns: ReadonlyArray<{
    readonly owner: OwnerRef;
    readonly breakdowns: ReadonlyArray<Breakdown>;
  }>;
  readonly conflicts: ReadonlyArray<ConflictView>;
  readonly owned: ReadonlyArray<OwnedView>;
  readonly proposals: ReadonlyArray<ActionProposal>;
  readonly refused: ReadonlyArray<{ readonly proposal: ActionProposal; readonly reason: string }>;
  // The graphs of the owners whose drivers make one (graph.ts).
  readonly graphs: ReadonlyArray<OwnedGraph>;
  // Drivers that could not work here, or failed, and why.
  readonly skipped: ReadonlyArray<SkippedView>;
}

// Each owner's claims with their own bytes.
const ownedViews = (
  map: OwnershipMap,
  sizes: ReadonlyMap<AbsolutePath, Sized>,
): ReadonlyArray<OwnedView> => {
  const own = ownTallies(map, sizes);
  const byOwner = Map.groupBy(map.claims.values(), (claim: Claim) => ownerId(claim.owner));
  return [...byOwner.values()].map((claims) => {
    const withOwn = claims.map((claim) => ({ claim, own: own.get(claim.path) ?? emptyTally }));
    const total = withOwn.reduce((sum: Tally, one) => addTallies(sum, one.own), emptyTally);
    const [first] = claims as [Claim, ...Array<Claim>];
    return { owner: first.owner, claims: withOwn, total, sizeOf: (path) => sizes.get(path), map };
  });
};

// A driver that claimed nothing, why, and whether its tool is installed at
// all (false: missing; true: there, but it could not be used).
interface SkippedView {
  readonly driver: string;
  readonly label: string;
  readonly reason: string;
  readonly installed: boolean;
}

interface Discovered {
  readonly claims: ReadonlyArray<Claim>;
  readonly skipped: ReadonlyArray<SkippedView>;
}

const skippedBy = (driver: Driver, reason: string, installed: boolean): Discovered => ({
  claims: [],
  skipped: [{ driver: driver.id, label: driver.label, reason, installed }],
});

// Law M2: what a driver claims where it does not scan is not its (it walked there for nothing),
// unless the claim only shelters: a cloud folder Sealed, a mount Excluded, wherever they are, take
// from the others and plan nothing of their own.
const scanned = (places: PlacesApi, driver: Driver, claims: ReadonlyArray<Claim>) => {
  const scan = places.scanOf(driver.id);
  return claims.filter(
    (claim) =>
      claim.boundary === "Sealed" ||
      claim.boundary === "Exclude" ||
      (scan !== null && covers(scan, places.mediumOf, claim.path)),
  );
};

const discoverOne = (driver: Driver, context: SurveyContext) =>
  Effect.gen(function* () {
    const availability = yield* driver.availability;
    const why = reasonUnavailable(availability);
    if (why !== null) return skippedBy(driver, why, availability._tag !== "Missing");
    const places = yield* Places;
    return yield* driver.discover(context).pipe(
      Effect.map((claims): Discovered => ({
        claims: scanned(places, driver, claims),
        skipped: [],
      })),
      Effect.catchTag("DriverError", (error) =>
        Effect.succeed(skippedBy(driver, error.message, true)),
      ),
    );
  }).pipe(walkingAs(driver.id));

const claimsOf = (drivers: ReadonlyArray<Driver>, context: SurveyContext) =>
  Effect.forEach(drivers, (driver) => discoverOne(driver, context));

// How many owners propose at once: drivers only read (git, the code host,
// the tools' own listings), each bounded by its tool.
const PROPOSING = 4;

// An action is known by its owner and id: the same one proposed twice (a
// reason given for each branch of one repository) is one.
const oncePerId = (proposals: ReadonlyArray<ActionProposal>) => {
  const seen = new Set<string>();
  return proposals.filter((proposal) => {
    const key = `${ownerId(proposal.owner)}#${proposal.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

interface OwnedGraph {
  readonly owner: OwnerRef;
  readonly nodes: ReadonlyArray<OwnerNode>;
}

interface Offered {
  readonly proposals: ReadonlyArray<ActionProposal>;
  readonly graphs: ReadonlyArray<OwnedGraph>;
}

const NOTHING: Offered = { proposals: [], graphs: [] };

// One owner's proposals, with its graph when its driver makes one.
const offeredBy = (driver: Driver, view: OwnedView, context: SurveyContext) => {
  const made =
    driver.graph === undefined
      ? Effect.map(driver.propose(view, context), (proposals): Offered => ({
          proposals,
          graphs: [],
        }))
      : Effect.map(driver.graph(view, context), (graph): Offered => ({
          proposals: graph.proposals,
          graphs: [{ owner: view.owner, nodes: settleNodes(graph.nodes) }],
        }));
  return made.pipe(
    Effect.catchTag("DriverError", () => Effect.succeed(NOTHING)),
    walkingAs(driver.id),
  );
};

const proposalsOf = (
  drivers: ReadonlyArray<Driver>,
  owned: ReadonlyArray<OwnedView>,
  context: SurveyContext,
) =>
  Effect.forEach(
    owned,
    (view) => {
      const driver = drivers.find((one) => one.id === view.owner.driver);
      if (driver === undefined) return Effect.succeed(NOTHING);
      return offeredBy(driver, view, context);
    },
    { concurrency: PROPOSING },
  ).pipe(
    Effect.map((all): Offered => ({
      proposals: oncePerId(all.flatMap((one) => one.proposals)),
      graphs: all.flatMap((one) => one.graphs),
    })),
  );

// Each owner's driver's own measurements, where it has any; a failure is no
// breakdown.
const breakdownsOf = (drivers: ReadonlyArray<Driver>, owned: ReadonlyArray<OwnedView>) =>
  Effect.forEach(owned, (view) => {
    const measure = drivers.find((one) => one.id === view.owner.driver)?.measure;
    if (measure === undefined) return Effect.succeed([]);
    return measure(view).pipe(
      Effect.map((breakdowns) =>
        breakdowns.length === 0 ? [] : [{ owner: view.owner, breakdowns }],
      ),
      Effect.catchTag("DriverError", () => Effect.succeed([])),
      walkingAs(view.owner.driver),
    );
  }).pipe(Effect.map((all) => all.flat()));

// A proposal names a node its owner's graph has, or none.
const nodeRefusal = (proposal: ActionProposal, graphs: ReadonlyArray<OwnedGraph>) => {
  const at = proposal.node?.id;
  if (at === undefined) return null;
  const graph = graphs.find((one) => ownerId(one.owner) === ownerId(proposal.owner));
  return graph?.nodes.some((node) => node.id === at) === true
    ? null
    : `it names ${at}, which is not in ${proposal.owner.label}'s graph`;
};

// What the engine judges proposals by: where the owner's home is and what runs, where each path is
// and what each driver scans (system/Places.ts), the owners' graphs.
interface Judging {
  readonly sheltered: Sheltered;
  readonly where: Where;
  readonly graphs?: ReadonlyArray<OwnedGraph>;
}

const judge = (
  proposals: ReadonlyArray<ActionProposal>,
  map: OwnershipMap,
  { sheltered, where, graphs = [] }: Judging,
) =>
  proposals.map((proposal) => ({
    proposal: withMedium(proposal, where.mediumOf),
    reason: refusal(proposal, map, sheltered, where) ?? nodeRefusal(proposal, graphs),
  }));

interface Settled {
  readonly where: Where;
  readonly drivers: ReadonlyArray<Driver>;
  readonly claims: ReadonlyArray<Claim>;
  readonly decisions: OwnershipDecisions;
  readonly sizes: ReadonlyMap<AbsolutePath, Sized>;
  readonly context: SurveyContext;
}

// What `claim`'s driver would propose for the contested path, were it given it.
const optionOf = (settled: Settled, conflict: Conflict, claim: Claim) =>
  Effect.gen(function* () {
    const decisions = new Map(settled.decisions).set(conflict.path, claim.owner.driver);
    const map = resolveOwnership(settled.claims, precedenceOf(settled.drivers), decisions);
    const view = ownedViews(map, settled.sizes).find(
      (one) => ownerId(one.owner) === ownerId(claim.owner),
    );
    if (view === undefined) return { claim, proposals: [] };
    const proposed = withModes(
      (yield* proposalsOf(settled.drivers, [view], settled.context)).proposals,
    ).proposals;
    const mine = proposed.filter((one) =>
      one.targets.some((path) => isAtOrUnder(path, conflict.path)),
    );
    const judging = { sheltered: settled.context, where: settled.where };
    const allowed = judge(mine, map, judging).filter((one) => one.reason === null);
    return { claim, proposals: allowed.map((one) => one.proposal) };
  });

const conflictViews = (settled: Settled, conflicts: ReadonlyArray<Conflict>) =>
  Effect.forEach(conflicts, (conflict) =>
    Effect.map(
      Effect.forEach(conflict.candidates, (claim) => optionOf(settled, conflict, claim)),
      (options): ConflictView => ({ conflict, sized: settled.sizes.get(conflict.path), options }),
    ),
  );

const precedenceOf = (drivers: ReadonlyArray<Driver>) => drivers.map((driver) => driver.id);

// The context with what the registered drivers manage of apps' data.
const withManaged = (drivers: ReadonlyArray<Driver>, context: SurveyContext): SurveyContext => ({
  ...context,
  managed: drivers.flatMap((driver) => driver.managedData ?? []),
});

// Who owns what now, without sizing: what verify checks a stored step against
// right before it runs (the engine's own refusal, the guards' cloud check).
export const currentOwnership = (given: SurveyContext, decisions: OwnershipDecisions = new Map()) =>
  Effect.gen(function* () {
    const { all } = yield* Drivers;
    const context = withManaged(all, given);
    const discovered = yield* claimsOf(all, context);
    return resolveOwnership(
      discovered.flatMap((one) => one.claims),
      precedenceOf(all),
      decisions,
    );
  });

// `decisions`: the owner's choice of driver for contested paths.
export const survey = (given: SurveyContext, decisions: OwnershipDecisions = new Map()) =>
  Effect.gen(function* () {
    const { all } = yield* Drivers;
    const context = withManaged(all, given);
    const walker = yield* Walker;
    const where = yield* Places;
    const discovered = yield* claimsOf(all, context);
    const claims = discovered.flatMap((one) => one.claims);
    const map = resolveOwnership(claims, precedenceOf(all), decisions);
    const walkable = [...map.claims.values()].filter((claim) => claim.boundary !== "Exclude");
    const contested = map.conflicts.map((conflict) => conflict.path);
    const sizes = yield* walker.size([...walkable.map((claim) => claim.path), ...contested]);
    const owned = ownedViews(map, sizes);
    const offered = yield* proposalsOf(all, owned, context);
    const moded = withModes(offered.proposals);
    const judged = [
      ...judge(moded.proposals, map, { sheltered: context, where, graphs: offered.graphs }),
      ...moded.refused,
    ];
    const settled: Settled = { where, drivers: all, claims, decisions, sizes, context };
    return {
      map,
      breakdowns: yield* breakdownsOf(all, owned),
      conflicts: yield* conflictViews(settled, map.conflicts),
      owned,
      proposals: judged.flatMap(({ proposal, reason }) => (reason === null ? [proposal] : [])),
      refused: judged.flatMap(({ proposal, reason }) =>
        reason === null ? [] : [{ proposal, reason }],
      ),
      graphs: offered.graphs,
      skipped: discovered.flatMap((one) => one.skipped),
    } satisfies Survey;
  });
