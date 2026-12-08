// A made-up machine for the drivers' tests: which drivers run, what the tools
// answer (Host.fixed), what the walker measures (and, if the test asks, every
// path it was asked to size), the rules and the config. A survey runs the real
// engine over it; verify runs a driver's verify with every guard passing.
import { Effect, Layer } from "effect";
import type { Config } from "../../src/domain/config.ts";
import { isAtOrUnder } from "../../src/domain/paths.ts";
import type { AbsolutePath } from "../../src/domain/primitives.ts";
import type { ActionProposal } from "../../src/engine/action.ts";
import type { Driver } from "../../src/engine/driver.ts";
import { AppInventory } from "../../src/engine/drivers/appFootprint/inventory.ts";
import { survey } from "../../src/engine/engine.ts";
import type { CloudEvictor } from "../../src/engine/evictor.ts";
import type { Verdict } from "../../src/engine/guard.ts";
import { type FixedHost, Host } from "../../src/engine/host.ts";
import type { OwnershipMap } from "../../src/engine/ownership.ts";
import { Drivers } from "../../src/engine/registry.ts";
import type { PathRule } from "../../src/engine/rule.ts";
import { pathRules } from "../../src/engine/rules/pathRules.ts";
import { fixedWalker, type Sized, Walker } from "../../src/engine/walker.ts";
import { HOME, measured, NOW } from "./constants.ts";
import { type GuardCoverage, onLayer } from "./guardStops.ts";
import { noEvictor, noReposEnv, probes } from "./engine.ts";

// Bytes by path; a path not listed is missing.
export type Sizes = Readonly<Record<string, number>>;

// What the Host answers; its home is always HOME.
export type TestHost = Omit<FixedHost, "home">;

export interface Machine {
  readonly drivers?: ReadonlyArray<Driver>;
  readonly host?: TestHost;
  readonly sizes?: Sizes;
  // Where the walker records every path it was asked to size.
  readonly asked?: Array<AbsolutePath>;
  // The survey's path rules; every rule by default.
  readonly rules?: ReadonlyArray<PathRule>;
  readonly config?: Config;
  // What evicts cloud files; none by default.
  readonly evictor?: Layer.Layer<CloudEvictor>;
}

const walker = (sizes: Sizes, asked: Array<AbsolutePath> | undefined) => {
  const known = new Map(
    Object.entries(sizes).map(([path, bytes]): [AbsolutePath, Sized] => [
      path as AbsolutePath,
      measured(bytes),
    ]),
  );
  return Layer.succeed(Walker, {
    size: (paths) =>
      Effect.sync(() => {
        asked?.push(...paths);
        return new Map(
          paths.map((path): [AbsolutePath, Sized] => [
            path,
            known.get(path) ?? { _tag: "Missing" },
          ]),
        );
      }),
    largest: fixedWalker(known).largest,
  });
};

export const machine = (given: Machine) =>
  Layer.mergeAll(
    Drivers.listed(given.drivers ?? []),
    walker(given.sizes ?? {}, given.asked),
    AppInventory.fixed({ bundles: [], complete: true }),
    Host.fixed({ home: HOME, ...given.host }),
    noReposEnv,
    given.evictor ?? noEvictor,
  );

export const surveyOf = (given: Machine) =>
  Effect.runPromise(
    survey({
      now: NOW,
      home: HOME,
      running: [],
      rules: given.rules ?? pathRules,
      ...(given.config === undefined ? {} : { config: given.config }),
    }).pipe(Effect.provide(machine(given))),
  );

export type Surveyed = Awaited<ReturnType<typeof surveyOf>>;

export const verifyOn = (
  driver: Driver,
  action: ActionProposal,
  map: OwnershipMap,
  given: Machine,
): Promise<Verdict> =>
  Effect.runPromise(
    driver
      .verify(action, { map, home: HOME, running: [], attended: true })
      .pipe(Effect.provide(Layer.merge(machine(given), probes()))),
  );

export const proposalsOf = (surveyed: Surveyed, kind: string, key?: string) =>
  surveyed.proposals.filter(
    (one) => one.kind === kind && (key === undefined || one.owner.key === key),
  );

export const trashed = (proposal: ActionProposal | undefined) =>
  proposal?.effect._tag === "Trash" ? [...proposal.effect.paths].toSorted() : [];

export const argvOf = (proposal: ActionProposal | undefined) =>
  proposal?.effect._tag === "ToolCommand" ? proposal.effect.argv : [];

// Every path an action would touch: its targets and its effect's paths.
const touchedBy = (proposal: ActionProposal): ReadonlyArray<string> => [
  ...proposal.targets,
  ...(proposal.effect._tag === "Trash" || proposal.effect._tag === "Evict"
    ? proposal.effect.paths
    : []),
];

// Whether any of the proposals would touch `root` or anything inside it.
export const anyTouches = (proposals: ReadonlyArray<ActionProposal>, root: string) =>
  proposals.some((one) => touchedBy(one).some((path) => isAtOrUnder(path, root)));

// `find <dir> -mindepth 1 -maxdepth 1 -mmin +<minutes>` as Host.fixed keys it.
export const findIdle = (dir: string, minutes: number) =>
  `find ${dir} -mindepth 1 -maxdepth 1 -mmin +${minutes}`;

// Law GD1 (tests/support/guardStops.ts) over what `given` plans: every guard of every step of the
// coverage's driver stops it when it fails alone.
// At verify the targets are still there, holding what was planned (the sizes `given` names win).
export const checkGuards = async (coverage: GuardCoverage, given: Machine) => {
  const found = await surveyOf(given);
  const planned = found.proposals.flatMap((one) =>
    one.targets.map(
      (target) => [target, one.frees._tag === "Known" ? one.frees.bytes : 1] as const,
    ),
  );
  const later = { ...given, sizes: { ...Object.fromEntries(planned), ...given.sizes } };
  await coverage.check(found.proposals, {
    run: onLayer(machine(later)),
    map: found.map,
    home: HOME,
  });
};
