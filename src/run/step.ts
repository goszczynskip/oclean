// A config changed since planning stops only the steps it protects, not the whole run.
// Laws: tests/oracles/refusal.oracle.test.ts (R1), tests/oracles/guards.oracle.test.ts (G1),
// tests/oracles/machine.oracle.test.ts (M3: changed facts never execute)
import { Effect, Option } from "effect";
import { CommandFailed, type PullRequestsError, type StoreError } from "../errors.ts";
import { actionKey } from "../domain/keepTarget.ts";
import type { Blocker } from "../domain/blocker.ts";
import type { EpochSeconds } from "../domain/primitives.ts";
import { isKeyHeld, type RunScope } from "../domain/records.ts";
import { isDestructiveSpec } from "../domain/safety.ts";
import type { Step, StepOutcome } from "../domain/step.ts";
import { refusal } from "../engine/refusal.ts";
import { confinedRefusal } from "../engine/confinement.ts";
import type { AppInventory } from "../engine/drivers/appFootprint/inventory.ts";
import type { ReposEnv } from "../engine/drivers/repos/env.ts";
import type { Driver, DriverError } from "../engine/driver.ts";
import { decodeFacts } from "../engine/effects.ts";
import type { CloudEvictor } from "../engine/evictor.ts";
import type { GuardProbes } from "../engine/guardEval.ts";
import type { LeftOut } from "../engine/guard.ts";
import { Host } from "../engine/host.ts";
import type { ActionProposal } from "../engine/action.ts";
import { protectionReason, type Sheltered } from "../engine/protection.ts";
import { Drivers } from "../engine/registry.ts";
import { type DriverStepSpec, fromStep } from "../engine/stepBridge.ts";
import type { Walker } from "../engine/walker.ts";
import { runningNow, Surveyed } from "../plan/surveyed.ts";
import type { PullRequests } from "../strategy/PullRequests.ts";
import type { Apps } from "../system/Apps.ts";
import type { Archiver } from "../system/Archiver.ts";
import type { Branches } from "../system/Branches.ts";
import type { Disk } from "../system/Disk.ts";
import type { Git } from "../system/Git.ts";
import { Places, walkingAs } from "../system/Places.ts";
import { Place } from "../system/Place.ts";
import { Settings } from "../system/Settings.ts";
import { Store } from "../store/Store.ts";

export type StepServices =
  | Store
  | Place
  | Settings
  | Git
  | Disk
  | Archiver
  | Apps
  | PullRequests
  | Branches
  // The engine: the drivers and the machine they work on.
  | Drivers
  | Host
  | Walker
  | AppInventory
  | ReposEnv
  | CloudEvictor
  | GuardProbes
  | Places
  | Surveyed;

// A tool's failure; verifying turns it into a reason not to run.
type ToolError = CommandFailed | PullRequestsError;

export type StepError = ToolError | StoreError;

// Why a step must not run now, and what in the way the owner can deal with.
export interface Stop {
  readonly reason: string;
  readonly blocker: Blocker | null;
}

const stopFor = (reason: string): Stop => ({ reason, blocker: null });

// What verifying says: stop, or go with the driver's step, less the paths its guards left out
// (NotModifiedSince `each`), which it says.
export type Verdict =
  | { readonly _tag: "Stop"; readonly stop: Stop }
  | {
      readonly _tag: "Go";
      readonly spec: DriverStepSpec;
      readonly leftOut: ReadonlyArray<LeftOut>;
    };

// Going on without some paths: what remains of its targets and of its Trash's paths; null when
// it cannot go without them (an effect other than the Trash's, or nothing left).
export const narrowed = (
  spec: DriverStepSpec,
  leftOut: ReadonlyArray<LeftOut>,
): DriverStepSpec | null => {
  if (leftOut.length === 0) return spec;
  if (spec.effect._tag !== "Trash") return null;
  const out = new Set<string>(leftOut.map((one) => one.path));
  const [target, ...targets] = spec.targets.filter((path) => !out.has(path));
  const [path, ...paths] = spec.effect.paths.filter((one) => !out.has(one));
  if (target === undefined || path === undefined) return null;
  return {
    ...spec,
    targets: [target, ...targets],
    effect: { _tag: "Trash", paths: [path, ...paths] },
  };
};

const stopped = (stop: Stop): Verdict => ({ _tag: "Stop", stop });

// What a step does; it may say what it freed or add a note.
type Action = Effect.Effect<StepOutcome | void, StepError, StepServices>;

const asCommandFailed = (error: DriverError) =>
  new CommandFailed({ command: error.driver, message: error.message });

const driverOf = (spec: DriverStepSpec) =>
  Effect.gen(function* () {
    const { all } = yield* Drivers;
    return all.find((one) => one.id === spec.driver) ?? null;
  });

// Whether an owner is there to answer a password prompt: they approved this
// step in this run; an automatic chore runs unattended.
const attendedOf = (step: Step) => "approval" in step.state && step.state.approval !== null;

// The run's scope: a worktree outside the scan roots is the repos driver's
// only when the run names it, as when it was planned.
const scopeOfRun = (step: Step) =>
  Effect.gen(function* () {
    const run = yield* (yield* Store).run(step.runId);
    return Option.match(run, {
      onNone: (): RunScope => ({ _tag: "All" }),
      onSome: (record) => record.scope,
    });
  });

// What the targets lead to through symlinks is protected too: a repository scanned through a
// symlinked folder names the running cleanup's checkout by another path. A step's effect stays
// inside its targets (refusal.ts).
const realRefusal = (action: ActionProposal, sheltered: Sheltered) =>
  Effect.gen(function* () {
    if (action.effect._tag === "ReportOnly") return null;
    const host = yield* Host;
    for (const target of action.targets) {
      const real = yield* host.realPath(target);
      const why = real === null || real === target ? null : protectionReason(real, sheltered);
      if (why !== null) return why;
    }
    return null;
  });

// Right before it acts, a step checks again, in order: its facts decode, it is not kept, it stays
// inside a confined home, the engine does not refuse it, then the driver's guards and its re-check.
const verifyWith = (driver: Driver, step: Step, spec: DriverStepSpec, now: EpochSeconds) =>
  Effect.gen(function* () {
    const action = fromStep(spec);
    yield* decodeFacts(driver, action);
    const holds = yield* (yield* Store).activeHolds(now);
    if (isKeyHeld(holds, "Action", actionKey(spec))) return stopFor("it is kept");
    const { home, confined } = yield* Place;
    const outside = confined ? confinedRefusal(action, home) : null;
    if (outside !== null) return stopFor(outside);
    const map = yield* (yield* Surveyed).ownership(yield* scopeOfRun(step));
    const sheltered = { home, running: yield* runningNow };
    // Where it is now and what its driver scans now (law M2, at act time too).
    const where = yield* Places;
    const refused =
      refusal(action, map, sheltered, where) ?? (yield* realRefusal(action, sheltered));
    if (refused !== null) return stopFor(refused);
    const verdict = yield* driver
      .verify(action, { ...sheltered, map, attended: attendedOf(step) })
      .pipe(walkingAs(driver.id));
    if (verdict._tag === "Go") return verdict.leftOut ?? [];
    return { reason: verdict.reasons.join("; "), blocker: verdict.blockers?.[0] ?? null };
  });

// A Destructive step runs only with the owner's confirmation (domain/safety.ts).
const unconfirmed = (step: Step, spec: DriverStepSpec) =>
  isDestructiveSpec(spec) && !("approval" in step.state && step.state.approval?.confirmDestructive)
    ? stopFor("it removes something for good and was not confirmed (--confirm-destructive)")
    : null;

const verifyDriverStep = (step: Step, spec: DriverStepSpec, now: EpochSeconds) =>
  Effect.gen(function* () {
    const refused = unconfirmed(step, spec);
    if (refused !== null) return refused;
    const driver = yield* driverOf(spec);
    if (driver === null) return stopFor(`its driver ${spec.driver} is not available here`);
    return yield* verifyWith(driver, step, spec, now).pipe(
      Effect.catchTag("DriverError", (error) => Effect.fail(asCommandFailed(error))),
    );
  });

// A tool that failed is a reason not to run; only a failing store stops the
// command.
const unless = (error: { readonly message: string }) =>
  Effect.succeed(stopFor(`it cannot be checked: ${error.message}`));

// Whether `step` may run now: with its driver's spec, or why not.
export const verify = (step: Step, now: EpochSeconds) => {
  const spec = step.spec;
  return verifyDriverStep(step, spec, now).pipe(
    Effect.catchTag("CommandFailed", unless),
    Effect.map((found): Verdict => {
      if (found !== null && "reason" in found) return stopped(found);
      const leftOut = found ?? [];
      const going = narrowed(spec, leftOut);
      return going === null
        ? stopped(stopFor(leftOut.map((one) => one.reason).join("; ")))
        : { _tag: "Go", spec: going, leftOut };
    }),
  );
};

// Does a verified step, marked as executing: its driver does it.
export const execute = (step: Step, spec: DriverStepSpec, discardChanges: boolean): Action =>
  Effect.gen(function* () {
    const driver = yield* driverOf(spec);
    if (driver === null) {
      return yield* new CommandFailed({ command: spec.driver, message: "driver not available" });
    }
    const context = { runId: step.runId, stepNo: step.no, discardChanges };
    return yield* driver
      .execute(fromStep(spec), context)
      .pipe(Effect.mapError(asCommandFailed), walkingAs(driver.id));
  });
