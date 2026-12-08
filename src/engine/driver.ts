// Drivers are plain values; what they need from the machine comes from services (Host, Walker,
// GuardProbes), so a test swaps the machine, not the driver.
// Order (engine.ts): availability → discover → [ownership, walker sizes] → measure? → propose.
// A stored step comes back to the same driver: verify → execute.
import { Data, type Effect, type Schema } from "effect";
import type { Config } from "../domain/config.ts";
import type { AbsolutePath, EpochSeconds, RunId, StepNo } from "../domain/primitives.ts";
import type { RunScope } from "../domain/records.ts";
import type { RunningPart } from "../domain/running.ts";
import type { StepOutcome } from "../domain/step.ts";
import type { Availability } from "../strategy/availability.ts";
import type { ActionProposal } from "./action.ts";
import type { Claim, OwnerRef } from "./claim.ts";
import type { GuardContext, GuardProbes } from "./guardEval.ts";
import type { Verdict } from "./guard.ts";
import type { AppInventory } from "./drivers/appFootprint/inventory.ts";
import type { Category } from "./drivers/manifest.ts";
import type { OwnerNode } from "./graph.ts";
import type { ReposEnv } from "./drivers/repos/env.ts";
import type { CloudEvictor } from "./evictor.ts";
import type { Host } from "./host.ts";
import type { Places } from "../system/Places.ts";
import type { ActionKind, DriverId, Platform } from "./ids.ts";
import type { OwnershipMap, Tally } from "./ownership.ts";
import type { PathRule } from "./rule.ts";
import type { Sized, Walker } from "./walker.ts";

export class DriverError extends Data.TaggedError("DriverError")<{
  readonly driver: DriverId;
  readonly message: string;
}> {}

// An app's data that a tool driver manages through the app's own tool
// (Docker Desktop's VM data through docker): the tool driver owns it, and
// appFootprint does not claim it, so the two never tie on it. `ids` are the
// app's bundle id and its app groups; `paths` are globs with `~`.
export interface ManagedData {
  readonly driver: DriverId;
  // Who manages it, as the owner reads it ("Docker").
  readonly by: string;
  readonly ids: ReadonlyArray<string>;
  readonly paths: ReadonlyArray<string>;
}

export interface SurveyContext {
  readonly now: EpochSeconds;
  readonly home: AbsolutePath;
  // What runs this cleanup (domain/running.ts): never removed (protection.ts).
  readonly running: ReadonlyArray<RunningPart>;
  // The ported rule data; a driver reads the rules whose owner is its own.
  readonly rules: ReadonlyArray<PathRule>;
  // What the run looks at, canonical (plan/projects.ts canonicalScope);
  // missing means everything.
  readonly scope?: RunScope;
  // config.json in force (each driver reads its own section: drivers/manifest.ts);
  // missing in tests that do not need it.
  readonly config?: Config;
  // What the registered tool drivers manage of apps' data (the engine fills
  // it from the registry).
  readonly managed?: ReadonlyArray<ManagedData>;
}

// The step a driver executes, for drivers that record what they did against
// it (an archive made by a step) or need the owner's consent details.
export interface ExecuteContext {
  readonly runId: RunId;
  readonly stepNo: StepNo;
  // The owner agreed to lose uncommitted changes (a worktree removal).
  readonly discardChanges: boolean;
}

// What one owner holds after ownership was settled and the walker sized it:
// the claims it won (each with its own bytes, nested claims of others taken
// out) and their total.
export interface OwnedView {
  readonly owner: OwnerRef;
  readonly claims: ReadonlyArray<{ readonly claim: Claim; readonly own: Tally }>;
  readonly total: Tally;
  readonly sizeOf: (path: AbsolutePath) => Sized | undefined;
  readonly map: OwnershipMap;
}

// What a driver measures beyond the walker's sizes (Docker's images inside its
// VM disk): labelled parts of one claim, which add up to no more than it.
export interface Breakdown {
  readonly path: AbsolutePath;
  readonly parts: ReadonlyArray<{ readonly label: string; readonly bytes: number }>;
}

// The services a driver may use. A platform service only one driver needs
// (the app inventory) joins this union rather than each driver widening it.
// The shape of an action kind's facts: decoded without services.
export type FactsSchema = Schema.Codec<unknown, unknown>;

export type DriverEnv = Host | Walker | AppInventory | ReposEnv | CloudEvictor | Places;

// An owner's graph (graph.ts) with the proposals for its nodes, made in one
// go: what a driver learns building the graph (a worktree's branch, a
// branch's pull request) is what it proposes on.
export interface OwnerGraph {
  readonly nodes: ReadonlyArray<OwnerNode>;
  readonly proposals: ReadonlyArray<ActionProposal>;
}

export interface Driver {
  readonly id: DriverId;
  readonly label: string;
  readonly category: Category;
  readonly platforms: ReadonlyArray<Platform>;
  // The action kinds it proposes, each with the schema of its facts, so a
  // stored step's facts decode before verify trusts them.
  readonly actions: ReadonlyMap<ActionKind, FactsSchema>;
  // Apps' data folders it manages through the app's own tool.
  readonly managedData?: ReadonlyArray<ManagedData>;
  readonly availability: Effect.Effect<Availability, never, DriverEnv>;
  // Cheap: lists folders and asks tools where their data is. Never sizes.
  readonly discover: (
    context: SurveyContext,
  ) => Effect.Effect<ReadonlyArray<Claim>, DriverError, DriverEnv>;
  readonly measure?: (
    owned: OwnedView,
  ) => Effect.Effect<ReadonlyArray<Breakdown>, DriverError, DriverEnv>;
  readonly propose: (
    owned: OwnedView,
    context: SurveyContext,
  ) => Effect.Effect<ReadonlyArray<ActionProposal>, DriverError, DriverEnv>;
  // A driver whose owners have layers: their graph and the proposals on it,
  // which the engine then takes in place of `propose`'s.
  readonly graph?: (
    owned: OwnedView,
    context: SurveyContext,
  ) => Effect.Effect<OwnerGraph, DriverError, DriverEnv>;
  // Right before executing: the guards, and the driver's own re-check of
  // the facts (the store path is still the same, the app still installed).
  readonly verify: (
    action: ActionProposal,
    context: GuardContext,
  ) => Effect.Effect<Verdict, DriverError, DriverEnv | GuardProbes>;
  readonly execute: (
    action: ActionProposal,
    context?: ExecuteContext,
  ) => Effect.Effect<StepOutcome, DriverError, DriverEnv>;
}
