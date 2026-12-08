// The repos and archives drivers over the machine in memory (world.ts), and
// what the old planner answered for the same machine (recorded), for the
// engine-repos tests.
import assert from "node:assert/strict";
import { WITHHELD } from "../../src/engine/withheld.ts";
import { Effect, Layer } from "effect";
import {
  AbsolutePath,
  Bytes,
  CommitSha,
  EpochSeconds,
  PrNumber,
} from "../../src/domain/primitives.ts";
import { ALL, type RunScope } from "../../src/domain/records.ts";
import { type ActionProposal, isDue } from "../../src/engine/action.ts";
import { AppInventory } from "../../src/engine/drivers/appFootprint/inventory.ts";
import { archivesDriver } from "../../src/engine/drivers/archives/driver.ts";
import { reposDriver } from "../../src/engine/drivers/repos/driver.ts";
import { ReposEnv } from "../../src/engine/drivers/repos/env.ts";
import { Archiver } from "../../src/system/Archiver.ts";
import { survey, type Survey } from "../../src/engine/engine.ts";
import { Host } from "../../src/engine/host.ts";
import { Drivers } from "../../src/engine/registry.ts";
import { type Sized, Walker } from "../../src/engine/walker.ts";
import { scopeKey } from "../../src/plan/surveyed.ts";
import type { MergedPull } from "../../src/strategy/PullRequests.ts";
import { HOME } from "./constants.ts";
import { makeWorld, START, WORKSPACE, type World } from "./world.ts";
import { noEvictor, probes } from "./engine.ts";
import { fixture } from "./fixtures.ts";
import type { GuardCoverage } from "./guardStops.ts";
import { Places } from "../../src/system/Places.ts";

export type Env = Awaited<ReturnType<typeof makeWorld>>;

export const sizedIn = (world: World, path: string): Sized => {
  const artifact = [...world.repos.values()].some((repo) => repo.artifacts.includes(path));
  const bytes =
    world.repos.get(path)?.bytes ??
    world.folders.get(path) ??
    world.files.get(path) ??
    (artifact ? 1000 : undefined);
  return bytes === undefined
    ? { _tag: "Missing" }
    : { _tag: "Measured", bytes: Bytes.make(bytes), complete: true };
};

export const walkerOf = (world: World) =>
  Layer.succeed(Walker, {
    size: (paths) => Effect.sync(() => new Map(paths.map((path) => [path, sizedIn(world, path)]))),
    largest: () => Effect.succeed([]),
  });

export interface Machine {
  readonly scope?: RunScope;
  readonly folders?: Readonly<Record<string, ReadonlyArray<string>>>;
  // What git (through the Host) answers, by the argv joined with spaces.
  readonly answers?: Readonly<Record<string, string>>;
}

type Folders = Readonly<Record<string, ReadonlyArray<string>>>;

// What each world's folders hold besides repositories (package.json,
// Cargo.toml, …), as the Host lists them.
const listings = new WeakMap<World, Folders>();

export const lists = (env: Env, folders: Folders) => {
  listings.set(env.world, { ...listings.get(env.world), ...folders });
};

// What each archive made on a machine left out, by repository.
export const excludedBy = new WeakMap<World, Map<string, ReadonlyArray<string>>>();

// The world's archiver, recording what each archive leaves out.
const recordingArchiver = (world: World) =>
  Layer.effect(
    Archiver,
    Effect.gen(function* () {
      const archiver = yield* Archiver;
      return {
        ...archiver,
        create: (repo: AbsolutePath, file: AbsolutePath, exclude: ReadonlyArray<AbsolutePath>) => {
          const seen = excludedBy.get(world) ?? new Map<string, ReadonlyArray<string>>();
          excludedBy.set(world, seen.set(repo, [...exclude]));
          return archiver.create(repo, file, exclude);
        },
      };
    }),
  );

export const machine = (env: Env, given: Machine = {}) =>
  Layer.mergeAll(
    Drivers.listed([reposDriver, archivesDriver]),
    Host.fixed({
      home: HOME,
      folders: { ...listings.get(env.world), ...given.folders },
      answers: given.answers ?? {},
    }),
    walkerOf(env.world),
    AppInventory.fixed({ bundles: [], complete: true }),
    probes(),
    // Fresh: the world's own env is built from the same layer.
    Layer.fresh(ReposEnv.layer).pipe(
      Layer.provide(Layer.merge(recordingArchiver(env.world), Places.local(HOME))),
    ),
    noEvictor,
  );

// Runs `effect` on the machine: the world's services and the drivers'.
export const inMachine = <A, E>(
  env: Env,
  effect: Effect.Effect<
    A,
    E,
    Layer.Success<ReturnType<typeof machine>> | Layer.Services<ReturnType<typeof machine>>
  >,
  given: Machine = {},
) =>
  // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each test's entry point.
  env.run(effect.pipe(Effect.provide(machine(env, given))));

export const surveyed = (env: Env, given: Machine = {}) =>
  inMachine(
    env,
    survey({
      now: EpochSeconds.make(env.world.now),
      home: HOME,
      running: [],
      rules: [],
      ...(given.scope === undefined ? {} : { scope: given.scope }),
    }),
    given,
  );

export const short = (path: string) => path.replace(`${WORKSPACE}/`, "");

// The step's subject as the old planner named it.
export const subjectOf = (one: ActionProposal) => {
  const facts = one.facts as { readonly root?: string };
  return oldKind(one.kind) === "RemoveArtifacts" && facts.root !== undefined
    ? facts.root
    : one.targets[0];
};

// The old planner planned what is due only, and removed a repository's
// dependencies and build artifacts in one step.
const oldKind = (kind: string) => (kind === "RemoveDependencies" ? "RemoveArtifacts" : kind);

export const kinds = (found: Survey) =>
  [
    ...new Set(
      found.proposals
        .filter((one) => one.effect._tag !== "ReportOnly" && isDue(one))
        .map((one) => `${oldKind(one.kind)} ${short(subjectOf(one))}`),
    ),
  ].toSorted();

const reasonsOf = (found: Survey, kind: string) =>
  found.proposals
    .filter((one) => one.kind === kind)
    .map((one) => ({ path: one.targets[0], reason: (one.facts as { reason: string }).reason }))
    .toSorted((a, b) => `${a.path}${a.reason}`.localeCompare(`${b.path}${b.reason}`));

export const leftAlone = (found: Survey) => reasonsOf(found, "LeftAlone");

// A project's removal withheld, with why (engine/withheld.ts).
export const withheldRemovals = (found: Survey) => reasonsOf(found, WITHHELD.repos);

// What the old planner (src/plan, retired for the drivers) planned for each
// test's machine, recorded before it went: per test, in the order asked,
// with the scope it was asked for.
interface Recorded {
  readonly scope: RunScope;
  readonly kinds: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
}

const recorded = JSON.parse(fixture("repos/old-planner.json")) as Readonly<
  Record<string, ReadonlyArray<Recorded>>
>;

const asked = new Map<string, number>();

const recordedFor = (test: string, scope: RunScope) => {
  const key = `${test}#${scopeKey(scope)}`;
  const nth = asked.get(key) ?? 0;
  asked.set(key, nth + 1);
  const found = (recorded[test] ?? []).filter((one) => scopeKey(one.scope) === scopeKey(scope));
  const one = found[nth];
  assert.ok(one !== undefined, `the old planner's answer for ${key} (${nth}) was not recorded`);
  return one;
};

const fullPath = (path: string) => (path.startsWith("/") ? path : `${WORKSPACE}/${path}`);

// The drivers propose what the old planner planned for the same machine and
// scope, and leave alone what it skipped, with the same reasons: a project's
// removal it skipped is withheld, with that reason (owner decision
// 2026-12-05), and so is one it never named (a kept repository, one not idle
// yet whose removal could not be offered anyway).
export const sameAsBefore = async (env: Env, test: string, scope: RunScope = ALL) => {
  const found = await surveyed(env, { scope });
  const before = recordedFor(test, scope);
  assert.deepEqual(kinds(found), before.kinds, `${scope._tag} steps`);
  const withheld = withheldRemovals(found);
  const named = (one: { path: string; reason: string }) =>
    withheld.some((other) => other.path === one.path && other.reason === one.reason);
  const skipped = before.skipped
    .map((one) => ({ path: fullPath(one.path), reason: one.reason }))
    .filter((one) => !named(one))
    .toSorted((a, b) => `${a.path}${a.reason}`.localeCompare(`${b.path}${b.reason}`));
  assert.deepEqual(leftAlone(found), skipped, `${scope._tag} left alone`);
  assert.deepEqual(found.refused, [], "the engine refuses none");
  return found;
};

export const fresh = async (setup: (world: World) => void) => {
  const env = await makeWorld();
  setup(env.world);
  return env;
};

export const project = (path: string): RunScope => ({
  _tag: "Project",
  path: AbsolutePath.make(path),
});

export const sha = (char: string) => CommitSha.make(char.repeat(40));
export const MAIN = sha("a");
export const HEAD = sha("b");
export const repo = `${WORKSPACE}/app`;
export const worktree = `${WORKSPACE}/app-feat`;

export const pull = (branch: string, head: CommitSha, number = 42): MergedPull => ({
  number: PrNumber.make(number),
  url: `https://github.test/app/pull/${number}`,
  branch,
  headRefOid: head,
  mergedAt: EpochSeconds.make(START - 3600),
  baseRefName: "main",
});

// A repository on main with a worktree on feat, whose pull request #42 was
// merged at feat's head; origin still has feat there.
export const merged = async () => {
  const env = await makeWorld();
  const { world } = env;
  world.tools.pullRequests = { _tag: "Available", version: "2.62.0" };
  world.add(repo, 1, START, { head: MAIN, branch: "main" });
  world.add(worktree, 1, START, { main: repo, branch: "feat", head: HEAD });
  world.branches.set(
    repo,
    new Map([
      ["main", MAIN],
      ["feat", HEAD],
    ]),
  );
  world.remoteBranches.set(
    repo,
    new Map([
      ["main", MAIN],
      ["feat", HEAD],
    ]),
  );
  world.defaultBranches.set(repo, ["main"]);
  world.tools.mergedPulls.set(repo, [pull("feat", HEAD)]);
  return env;
};

export const ofKind = (found: Survey, kind: string) => {
  const one = found.proposals.find((each) => each.kind === kind);
  assert.ok(one !== undefined, kind);
  return one;
};

export const verifyIn = (env: Env, found: Survey, action: ActionProposal) =>
  inMachine(
    env,
    reposDriver.verify(action, { map: found.map, home: HOME, running: [], attended: true }),
  );

export const executeIn = (env: Env, action: ActionProposal) =>
  inMachine(env, reposDriver.execute(action));

// Law GD1 (guardStops.ts) over the steps `found` planned, on the world's machine.
export const checkGuardsIn = (
  coverage: GuardCoverage,
  env: Env,
  found: Survey,
  {
    steps = found.proposals,
    given = {},
  }: { steps?: ReadonlyArray<ActionProposal>; given?: Machine } = {},
) =>
  coverage.check(steps, {
    run: (effect) => inMachine(env, effect, given),
    map: found.map,
    home: HOME,
  });
