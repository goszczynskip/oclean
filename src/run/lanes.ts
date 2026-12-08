// Drivers whose paths overlap share a lane, so two steps on overlapping paths never act at once.
// Within a lane an owner's tool commands go before its Trash: the tool cleans what it knows first
// (`brew cleanup` empties its downloads) and the Trash finds the rest gone, which is not a failure.
// Laws: tests/oracles/lanes.oracle.test.ts (L1)
import { overlaps } from "../domain/paths.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import type { Step } from "../domain/step.ts";

// At most this many lanes act at once.
export const LANES_AT_ONCE = 3;

interface Placed {
  readonly step: Step;
  readonly driver: string;
  readonly owner: string;
  readonly paths: ReadonlyArray<AbsolutePath>;
  // Tool commands first, then evictions, then the Trash.
  readonly rank: number;
}

const RANKS: Readonly<Record<string, number>> = { ToolCommand: 0, Evict: 1, Trash: 2 };

const placed = (step: Step): Placed => {
  const spec = step.spec;
  const cwd = spec.effect._tag === "ToolCommand" ? spec.effect.cwd : null;
  return {
    step,
    driver: spec.driver,
    owner: `${spec.driver}/${spec.owner.key}`,
    paths: cwd === null ? spec.targets : [...spec.targets, cwd],
    rank: RANKS[spec.effect._tag] ?? 2,
  };
};

const pathsOf = (group: ReadonlyArray<Placed>) => group.flatMap((one) => one.paths);

const touches = (a: ReadonlyArray<Placed>, b: ReadonlyArray<Placed>) => {
  const theirs = pathsOf(b);
  return pathsOf(a).some((path) => theirs.some((other) => overlaps(path, other)));
};

// Drivers' groups, merged while any two of them overlap.
const merged = (groups: ReadonlyArray<ReadonlyArray<Placed>>) => {
  const lanes: Array<Array<Placed>> = [];
  for (const group of groups) {
    const joined = lanes.filter((lane) => touches(lane, group));
    const rest = lanes.filter((lane) => !joined.includes(lane));
    lanes.length = 0;
    lanes.push(...rest, [...joined.flat(), ...group]);
  }
  return lanes;
};

// A lane's order: by step, an owner's tool commands before its Trash.
const ordered = (lane: ReadonlyArray<Placed>) => {
  const owners = [...new Set(lane.toSorted((a, b) => a.step.no - b.step.no).map((p) => p.owner))];
  return owners.flatMap((owner) =>
    lane
      .filter((one) => one.owner === owner)
      .toSorted((a, b) => a.rank - b.rank || a.step.no - b.step.no)
      .map((one) => one.step),
  );
};

// The run's steps in lanes, the lanes in the order of their first step.
export const lanesOf = (steps: ReadonlyArray<Step>): ReadonlyArray<ReadonlyArray<Step>> => {
  const all = steps.map((step) => placed(step));
  const drivers = [...new Set(all.map((one) => one.driver))];
  const groups = drivers.map((driver) => all.filter((one) => one.driver === driver));
  return merged(groups)
    .map((lane) => ordered(lane))
    .toSorted((a, b) => (a[0]?.no ?? 0) - (b[0]?.no ?? 0));
};
