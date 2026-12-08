// A run's lanes (law L1 of the runs): on generated steps of a few drivers and
// owners over a small tree of folders, every step is in one lane, two steps
// of one driver or on overlapping paths share a lane (so two steps on one
// folder never act at once), and within a lane each owner's tool commands go
// before its evictions, before its Trash.
import { array, constantFrom, nat, option, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import type { Step } from "../../src/domain/step.ts";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";

const PATHS = ["/h/a", "/h/a/b", "/h/a/b/c", "/h/d", "/h/d/e", "/h/f"] as const;
const DRIVERS = ["repos", "homebrew", "devToolData", "docker"] as const;
const EFFECTS = ["Trash", "ToolCommand", "Evict"] as const;

const draftArb = record({
  driver: constantFrom(...DRIVERS),
  key: constantFrom("k1", "k2"),
  effect: constantFrom(...EFFECTS),
  targets: array(constantFrom(...PATHS), { minLength: 1, maxLength: 2 }),
  // Where a tool command runs, besides its targets.
  cwd: option(constantFrom(...PATHS), { nil: null }),
});

type Draft = typeof draftArb extends import("fast-check").Arbitrary<infer T> ? T : never;

interface Plan {
  readonly steps: ReadonlyArray<Draft>;
  readonly order: number;
}

// The steps as a run stores them, numbered in a drawn order.
const stepsOf = (plan: Plan): ReadonlyArray<Step> =>
  plan.steps.map((one, at) => {
    const effect =
      one.effect === "ToolCommand"
        ? { _tag: "ToolCommand", argv: ["tool"], cwd: one.cwd }
        : { _tag: one.effect, paths: one.targets };
    return {
      runId: 1,
      no: ((at + plan.order) % plan.steps.length) + 1,
      subject: one.targets[0],
      spec: {
        _tag: "DriverAction",
        driver: one.driver,
        owner: { driver: one.driver, key: one.key, label: one.key },
        targets: one.targets,
        effect,
      },
    } as unknown as Step;
  });

const drive = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const { lanesOf } = await import("../../src/run/lanes.ts");
  observe(
    "lanes",
    lanesOf(stepsOf(plan)).map((lane) => lane.map((step) => step.no)),
  );
};

// ---- the model ------------------------------------------------------------------------

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);
const overlap = (a: string, b: string) => under(a, b) || under(b, a);

interface Placed {
  readonly no: number;
  readonly driver: string;
  readonly owner: string;
  readonly paths: ReadonlyArray<string>;
  readonly rank: number;
}

const RANK: Readonly<Record<string, number>> = { ToolCommand: 0, Evict: 1, Trash: 2 };

const placedOf = (plan: Plan): ReadonlyArray<Placed> =>
  stepsOf(plan).map((step, at) => {
    const one = plan.steps[at] as Draft;
    return {
      no: step.no,
      driver: one.driver,
      owner: `${one.driver}/${one.key}`,
      paths:
        one.effect === "ToolCommand" && one.cwd !== null ? [...one.targets, one.cwd] : one.targets,
      rank: RANK[one.effect] ?? 2,
    };
  });

// Which steps must share a lane: one driver's, or on overlapping paths, and
// so on through each other.
const togetherOf = (placed: ReadonlyArray<Placed>) => {
  const lane = new Map(placed.map((one) => [one.no, one.no]));
  const find = (no: number): number => {
    const up = lane.get(no) ?? no;
    return up === no ? no : find(up);
  };
  for (const a of placed) {
    for (const b of placed) {
      const touch =
        a.driver === b.driver ||
        a.paths.some((path) => b.paths.some((other) => overlap(path, other)));
      if (touch) lane.set(find(a.no), find(b.no));
    }
  }
  return (no: number) => find(no);
};

// Within a lane, each owner in the order of its first step, its steps by
// tool command, eviction, Trash, then by number.
const laneOrder = (placed: ReadonlyArray<Placed>, nos: ReadonlyArray<number>) => {
  const mine = placed.filter((one) => nos.includes(one.no)).toSorted((a, b) => a.no - b.no);
  const owners = [...new Set(mine.map((one) => one.owner))];
  return owners.flatMap((owner) =>
    mine
      .filter((one) => one.owner === owner)
      .toSorted((a, b) => a.rank - b.rank || a.no - b.no)
      .map((one) => one.no),
  );
};

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const lanes = (observations.find((one) => one.checkpoint === "lanes")?.value ??
    []) as ReadonlyArray<ReadonlyArray<number>>;
  const placed = placedOf(plan);
  const laneOf = togetherOf(placed);
  const groups = [...Map.groupBy(placed, (one) => laneOf(one.no)).values()].map((group) =>
    group.map((one) => one.no).toSorted((a, b) => a - b),
  );
  return (
    differs(
      "lanes",
      "L1 every step is in one lane, and two steps share a lane exactly when one driver's or on overlapping paths, through each other",
      lanes
        .map((lane) => lane.toSorted((a, b) => a - b))
        .toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0)),
      groups.toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0)),
    ) ??
    differs(
      "lanes",
      "L1 within a lane each owner's tool commands go before its evictions, before its Trash",
      lanes,
      lanes.map((lane) => laneOrder(placed, lane)),
    ) ??
    pass
  );
};

oracleProperty<Plan, null>({
  id: "lanes",
  law: {
    statement:
      "For every run's steps (drivers, owners, effects, targets and a tool's folder), every step is in one lane, two steps share a lane exactly when they are one driver's or touch overlapping paths, through each other, so two steps on one folder never act at once, and within a lane each owner's tool commands go before its evictions, before its Trash (L1)",
    authority:
      "owner decision 2026-12-04 (the runs laws of the inventory: L1 overlapping paths share a lane); src/run/lanes.ts's contract (a tool cleans what it knows before the Trash finds the rest gone)",
    limits:
      "lanesOf alone, on six folders: how many lanes act at once (LANES_AT_ONCE) is the executor's, tests/run-parts.test.ts's; lanes' order among themselves is free",
  },
  owns: ["src/run/lanes.ts#lanesOf"],
  histories: {
    arbitrary: record({ steps: array(draftArb, { minLength: 1, maxLength: 7 }), order: nat(6) }),
    runs: 800,
    fixedSeeds: [1, 2],
  },
  model: () => null,
  driver: recording(drive),
  check: (plan, observations) => thrownVerdict(observations) ?? check(plan, observations),
});
