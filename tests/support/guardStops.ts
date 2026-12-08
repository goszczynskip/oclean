// Law GD1 (tests/oracles/guards.oracle.test.ts states G1): every guard a driver plans stops the
// step when that guard alone fails. A driver's guards are asserted by running them failing through
// its own verify, never by their tags. Each registered driver has one test file that calls
// `guardCoverage(driver)` (tests/driver-guard-coverage.test.ts); that file feeds it the steps its
// fixtures plan, and when the file ends every action kind the driver declares must have been checked.
import assert from "node:assert/strict";
import type { ProcessLine } from "../../src/engine/guardEval.ts";
import { Effect, type Layer, Match } from "effect";
import { afterAll } from "vitest";
import { AbsolutePath, EpochSeconds } from "../../src/domain/primitives.ts";
import type { ActionProposal } from "../../src/engine/action.ts";
import type { Claim } from "../../src/engine/claim.ts";
import type { Driver, DriverEnv } from "../../src/engine/driver.ts";
import type { Guard, Probe } from "../../src/engine/guard.ts";
import {
  evaluate,
  type GuardContext,
  GuardProbes,
  type GuardProbesApi,
} from "../../src/engine/guardEval.ts";
import type { ActionKind } from "../../src/engine/ids.ts";
import type { OwnershipMap } from "../../src/engine/ownership.ts";
import { passingProbes } from "./engine.ts";

// What the driver's verify needs besides the guard probes, as its test builds it: how to run an
// effect on the test's machine, the survey's ownership map and the home.
export interface VerifyEnv {
  readonly run: <A, E>(effect: Effect.Effect<A, E, DriverEnv>) => Promise<A>;
  readonly map: OwnershipMap;
  readonly home: AbsolutePath;
}

// A machine given as a layer.
export const onLayer =
  (layer: Layer.Layer<DriverEnv>) =>
  <A, E>(effect: Effect.Effect<A, E, DriverEnv>) =>
    Effect.runPromise(effect.pipe(Effect.provide(layer)));

interface Failing {
  readonly probes: GuardProbesApi;
  readonly context: GuardContext;
}

const firstPath = (guard: Guard): AbsolutePath | null =>
  "paths" in guard ? guard.paths[0] : "path" in guard ? guard.path : null;

// The probes under which every SameIdentity guard of the step still sees the file it planned on.
const passingFor = (guards: ReadonlyArray<Guard>): GuardProbesApi => {
  const planned = new Map(
    guards.flatMap((guard) =>
      guard._tag === "SameIdentity"
        ? [[guard.path, { device: guard.device, inode: guard.inode }] as const]
        : [],
    ),
  );
  return {
    ...passingProbes,
    identity: (path) => Effect.succeed(planned.get(path) ?? { device: 1, inode: 2 }),
  };
};

const sealedAt = (path: AbsolutePath, map: OwnershipMap): OwnershipMap => {
  const claim: Claim = {
    path,
    owner: { driver: "cloud", key: "test", label: "a cloud folder" } as Claim["owner"],
    strength: "Exact",
    evidence: [{ _tag: "Name", name: "cloud", source: "test" }],
    facet: null,
    boundary: "Sealed",
  };
  return { ...map, claims: new Map([...map.claims, [path, claim]]) };
};

// A process of the guard's own, its app's to end: what fails the guard however its profile
// lets helpers run.
const runningFor = (guard: Extract<Guard, { _tag: "ProcessNotRunning" }>): ProcessLine | null => {
  const started = { _tag: "Started", by: "Terminal" } as const;
  const [name] = guard.names;
  if (name !== undefined) return { pid: 7, name, args: name, launch: started };
  const [bundle] = guard.bundlePaths;
  if (bundle !== undefined) {
    return {
      pid: 7,
      name: "helper",
      args: `${bundle}/Contents/MacOS/helper`,
      launch: { _tag: "App", bundle },
    };
  }
  const [id] = guard.bundleIds;
  return id === undefined
    ? null
    : { pid: 7, name: "helper", args: `/x/${id}/helper`, launch: started };
};

// The machine's answers under which exactly `guard` fails; null when nothing can fail it (a
// process guard that names no process), which is itself a defect of the plan.
const failing = (guard: Guard, step: ReadonlyArray<Guard>, env: VerifyEnv): Failing | null => {
  const base = passingFor(step);
  const context: GuardContext = { map: env.map, home: env.home, running: [], attended: true };
  const within = (path: AbsolutePath) => "paths" in guard && guard.paths.includes(path);
  const answering = (overrides: Partial<GuardProbesApi>): Failing => ({
    probes: { ...base, ...overrides },
    context,
  });
  return Match.valueTags(guard, {
    ProcessNotRunning: (one) => {
      const line = runningFor(one);
      return line === null ? null : answering({ processes: Effect.succeed([line]) });
    },
    NotModifiedSince: ({ since }) =>
      answering({
        newestChange: (path) => Effect.succeed(EpochSeconds.make(within(path) ? since + 1 : 0)),
      }),
    SameIdentity: (one) =>
      answering({
        identity: (path) =>
          path === one.path
            ? Effect.succeed({ device: one.device, inode: one.inode + 1 })
            : base.identity(path),
      }),
    NotMountPoint: () =>
      answering({ identity: (path) => Effect.succeed({ device: within(path) ? 9 : 1, inode: 2 }) }),
    NotProtected: () =>
      answering({
        realPath: (path) =>
          Effect.succeed(within(path) ? AbsolutePath.make("/System/Library/x") : path),
      }),
    NoOpenHandles: ({ paths }) =>
      answering({ openFiles: () => Effect.succeed([{ path: paths[0], by: null }]) }),
    OwnerAbsent: ({ bundleIds }) =>
      answering({ installed: () => Effect.succeed([bundleIds[0] ?? "an app"]) }),
    ToolAvailable: ({ tool }) => answering({ onPath: (asked) => Effect.succeed(asked !== tool) }),
    NotCloudFolder: ({ paths }) => ({
      probes: base,
      context: { ...context, map: sealedAt(paths[0], env.map) },
    }),
    CloudSynced: ({ paths }) => answering({ unsynced: () => Effect.succeed([paths[0]]) }),
    NoBootedSimulator: () => answering({ bootedSimulators: Effect.succeed(1) }),
    AdminRequired: () => ({ probes: base, context: { ...context, attended: false } }),
    SameMedium: ({ places }) =>
      answering({
        medium: () =>
          Effect.succeed({
            medium: places[0].medium === "VmShare" ? "Local" : "VmShare",
            mount: places[0].mount,
            place: places[0].mount,
            fsType: "nfs",
            label: "OrbStack",
            readOnly: false,
          }),
      }),
  });
};

// The probes are provided innermost, so they win over any the test's machine has.
const run = <A, E>(
  effect: Effect.Effect<A, E, DriverEnv | GuardProbes>,
  env: VerifyEnv,
  probes: GuardProbesApi,
) => env.run(effect.pipe(Effect.provideService(GuardProbes, probes)));

const describeGuard = (step: ActionProposal, guard: Guard) =>
  `${step.kind} on ${step.targets[0]}: ${guard._tag}${firstPath(guard) === null ? "" : ` (${firstPath(guard)})`}`;

// With every guard passing the step goes (so a stop below is the guard's, not the driver's own
// re-check); then each guard fails alone, and the driver's verify must stop, saying its reason.
const checkStep = async (driver: Driver, step: ActionProposal, env: VerifyEnv) => {
  const context: GuardContext = { map: env.map, home: env.home, running: [], attended: true };
  const control = await run(driver.verify(step, context), env, passingFor(step.guards));
  assert.deepEqual(
    control,
    { _tag: "Go" },
    `${step.kind} on ${step.targets[0]}: stops with every guard passing`,
  );
  for (const guard of step.guards) {
    const what = describeGuard(step, guard);
    const answers = failing(guard, step.guards, env);
    assert.ok(answers !== null, `${what}: no answer of the machine fails this guard`);
    const probe: Probe = await run(evaluate(guard, answers.context), env, answers.probes);
    assert.equal(probe._tag, "Fail", `${what}: the failing answers did not fail it`);
    const reason = probe._tag === "Fail" ? probe.reason : "";
    const verdict = await run(driver.verify(step, answers.context), env, answers.probes);
    assert.equal(verdict._tag, "Stop", `${what}: the step went ahead with this guard failing`);
    const reasons = verdict._tag === "Stop" ? verdict.reasons : [];
    assert.ok(reasons.includes(reason), `${what}: the stop does not say "${reason}"`);
  }
};

export interface GuardCoverage {
  // Checks every guard of every step of this driver among `steps`.
  readonly check: (steps: ReadonlyArray<ActionProposal>, env: VerifyEnv) => Promise<void>;
}

// For the one test file of the driver: when the file ends, every action kind the driver declares
// has had a step checked (a step that plans no guard, such as git gc, holds the law trivially).
export const guardCoverage = (driver: Driver): GuardCoverage => {
  const seen = new Set<ActionKind>();
  afterAll(() => {
    const missing = [...driver.actions.keys()].filter((kind) => !seen.has(kind));
    assert.deepEqual(missing, [], `${driver.id}: action kinds whose guards no test failed`);
  });
  return {
    check: async (steps, env) => {
      const own = steps.filter((step) => step.owner.driver === driver.id);
      assert.ok(own.length > 0, `${driver.id}: no step to check`);
      for (const step of own) {
        // A report never becomes a step: nothing runs, so no guard is owed.
        if (step.effect._tag === "ReportOnly") {
          seen.add(step.kind);
          continue;
        }
        await checkStep(driver, step, env);
        seen.add(step.kind);
      }
    },
  };
};
