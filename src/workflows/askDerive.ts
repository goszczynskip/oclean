import { type Ask, askIdOf, type AskOption, option, parseAskId } from "../domain/ask.ts";
import { profileOf } from "../engine/drivers/appFootprint/profiles.ts";
import type { Blocker } from "../domain/blocker.ts";
import { traitsOf } from "../domain/machine.ts";
import { runRef, stepRef } from "../domain/primitives.ts";
import type { Step } from "../domain/step.ts";
import { driverLabelOf } from "../engine/categories.ts";
import { exclusiveChoice, modeOf } from "../engine/modes.ts";
import { fromStep } from "../engine/stepBridge.ts";
import type { RunRecord } from "../domain/records.ts";

const driverOf = (step: Step) => step.spec.driver;

const count = (steps: ReadonlyArray<unknown>) =>
  steps.length === 1 ? "1 item" : `${steps.length} items`;

const blockerOptions = (blocker: Blocker): ReadonlyArray<AskOption> => [
  ...(blocker.resolve === null ? [] : [option("resolve", blocker.resolve.label, "Resolve", true)]),
  option("retry", "Try again", "Retry", blocker.resolve === null),
  option("skip", "Skip these", "Skip"),
];

// One Blocker ask per driver and blocker, with the steps (or actions) it holds.
export const blockerAsk = (
  run: string | null,
  driver: string,
  blocker: Blocker,
  steps: ReadonlyArray<string>,
): Ask => ({
  id: askIdOf({ _tag: "Blocker", driver, blocker: blocker.id }),
  run,
  driver,
  driverLabel: driverLabelOf(driver),
  kind: "Blocker",
  title: blocker.label,
  detail: `${count(steps)} ${steps.length === 1 ? "waits" : "wait"} for it${blocker.help === undefined ? "" : `. ${blocker.help}`}`,
  steps,
  options: blockerOptions(blocker),
});

// What a blocker holds back: the steps (or actions) of one driver it is in the way of.
export interface BlockerGroup {
  readonly driver: string;
  readonly blocker: Blocker;
  readonly steps: ReadonlyArray<string>;
}

// The driver an apps ask is filed under: every app the steps need closed, whoever's steps.
export const APPS = "apps";

const appIdOf = (blocker: Blocker) =>
  blocker.kind === "AppRunning" && blocker.resolve?.action === "QuitApp"
    ? blocker.id.slice("app:".length)
    : null;

const nameOfApp = (blocker: Blocker) => blocker.label.replace(/ is running$/, "");

const listed = (names: ReadonlyArray<string>) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

// One ask for every app the steps need closed (one consent, owner decision 2026-12-05): its id
// names them, `blocker:apps:<id>,<id>`; each is closed as its profile says, all at once.
const appsAsk = (run: string | null, groups: ReadonlyArray<BlockerGroup>): Ask => {
  // By bundle id: the same apps make the same ask, whatever order their steps were found in.
  const apps = [...Map.groupBy(groups, (group) => appIdOf(group.blocker) ?? "")]
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([bundleId, mine]) => {
      const [first] = mine;
      if (first === undefined) return [];
      return [
        {
          bundleId,
          name: nameOfApp(first.blocker),
          bundle: first.blocker.bundle ?? null,
          steps: [...new Set(mine.flatMap((group) => group.steps))],
        },
      ];
    });
  const steps = [...new Set(apps.flatMap((app) => app.steps))];
  const names = apps.map((app) => app.name);
  const lines = apps.map((app) => {
    const closing = profileOf([app.bundleId]).closing;
    return `${app.name} (${count(app.steps)}${closing === null ? "" : `; ${closing}`})`;
  });
  const one = apps.length === 1;
  return {
    id: askIdOf({
      _tag: "Blocker",
      driver: APPS,
      blocker: apps.map((app) => app.bundleId).join(","),
    }),
    run,
    driver: APPS,
    driverLabel: "Apps",
    kind: "Blocker",
    title: one ? `${names[0]} is running` : `${apps.length} apps are running`,
    detail: `Close ${one ? "it" : "them"} to clean what ${one ? "it holds" : "they hold"}: ${lines.join(", ")}. Each closes as its Quit menu does (an app that asks to save asks you); nothing is forced.`,
    steps,
    options: [
      option("resolve", one ? `Close ${names[0]}` : `Close ${listed(names)}`, "Resolve", true),
      option("retry", "Try again", "Retry"),
      option("skip", "Skip these", "Skip"),
    ],
    apps: apps.map((app) => ({
      bundleId: app.bundleId,
      name: app.name,
      bundle: app.bundle,
      note: profileOf([app.bundleId]).note,
    })),
  };
};

// The asks of what is in the way: every app to close in one ask, each other blocker its own.
export const blockerAsks = (
  run: string | null,
  groups: ReadonlyArray<BlockerGroup>,
): ReadonlyArray<Ask> => {
  const apps = groups.filter((group) => appIdOf(group.blocker) !== null);
  const others = groups.filter((group) => appIdOf(group.blocker) === null);
  return [
    ...(apps.length === 0 ? [] : [appsAsk(run, apps)]),
    ...others.map((group) => blockerAsk(run, group.driver, group.blocker, group.steps)),
  ];
};

// The apps an apps ask names, by bundle id; null for another ask.
export const appsOfAsk = (id: string): ReadonlyArray<string> | null => {
  const parsed = parseAskId(id);
  return parsed?._tag === "Blocker" && parsed.driver === APPS ? parsed.blocker.split(",") : null;
};

const heldAsks = (run: string, steps: ReadonlyArray<Step>) => {
  const groups = new Map<string, { driver: string; blocker: Blocker; steps: Array<string> }>();
  for (const step of steps) {
    if (step.state._tag !== "Held") continue;
    const driver = driverOf(step);
    const key = `${driver}\n${step.state.blocker.id}`;
    const group = groups.get(key) ?? { driver, blocker: step.state.blocker, steps: [] };
    group.steps.push(stepRef(step.no));
    groups.set(key, group);
  }
  return blockerAsks(run, [...groups.values()]);
};

const modeWords = (step: Step) => {
  const proposal = fromStep(step.spec);
  return `${modeOf(proposal) === "Deeper" ? "Deeper" : "Default"}: ${proposal.why}`;
};

const choiceAsk = (run: string, pair: readonly [Step, Step]): Ask => {
  const [base, deeper] = pair;
  const driver = driverOf(base);
  return {
    id: askIdOf({ _tag: "Choice", driver, step: stepRef(base.no) }),
    run,
    driver,
    driverLabel: driverLabelOf(driver),
    kind: "Choice",
    title: "Both ways of one item were chosen: which one?",
    detail: base.subject,
    steps: [stepRef(base.no), stepRef(deeper.no)],
    options: [
      option(stepRef(base.no), modeWords(base), "Confirm", true),
      option(stepRef(deeper.no), modeWords(deeper), "Confirm"),
      option("skip", "Neither", "Skip"),
    ],
  };
};

const NEEDS = {
  discard: {
    title: "Uncommitted changes would be lost",
    confirm: "Lose the changes",
  },
  destructive: {
    title: "Removes something for good",
    confirm: "Remove them",
  },
  decide: {
    title: "Waits for your decision",
    confirm: "Clean them",
  },
} as const;

type Need = keyof typeof NEEDS;

const needOf = (step: Step): Need => {
  const traits = traitsOf(step.spec);
  if (traits.losesChanges) return "discard";
  return traits.destructive ? "destructive" : "decide";
};

const confirmAsks = (run: string, steps: ReadonlyArray<Step>) => {
  const groups = new Map<string, { driver: string; need: Need; steps: Array<string> }>();
  for (const step of steps) {
    const driver = driverOf(step);
    const need = needOf(step);
    const key = `${driver}\n${need}`;
    const group = groups.get(key) ?? { driver, need, steps: [] };
    group.steps.push(stepRef(step.no));
    groups.set(key, group);
  }
  return [...groups.values()].map((group): Ask => ({
    id: askIdOf({ _tag: "Confirm", driver: group.driver, need: group.need }),
    run,
    driver: group.driver,
    driverLabel: driverLabelOf(group.driver),
    kind: "Confirm",
    title: NEEDS[group.need].title,
    detail: count(group.steps),
    steps: group.steps,
    options: [
      option("confirm", NEEDS[group.need].confirm, "Confirm", true),
      option("skip", "Skip these", "Skip"),
    ],
  }));
};

// The chosen steps still undecided: pairs of ways first, then the rest.
const undecidedAsks = (run: string, steps: ReadonlyArray<Step>) => {
  const open = steps.filter((step) => step.state._tag === "Proposed");
  const driven = open.map((step) => ({ item: step, proposal: fromStep(step.spec) }));
  const pairs = exclusiveChoice(driven);
  const paired = new Set(pairs.flat().map((step) => step.no));
  return [
    ...pairs.map((pair) => choiceAsk(run, pair)),
    ...confirmAsks(
      run,
      open.filter((step) => !paired.has(step.no)),
    ),
  ];
};

export const asksOf = (run: RunRecord, steps: ReadonlyArray<Step>): ReadonlyArray<Ask> => {
  const ref = runRef(run.id);
  return [...heldAsks(ref, steps), ...(run.snapshot === null ? [] : undecidedAsks(ref, steps))];
};

// The ask each step waits on, by step number.
export const askOfStep = (asks: ReadonlyArray<Ask>): ReadonlyMap<string, string> =>
  new Map(asks.flatMap((ask) => ask.steps.map((step) => [step, ask.id] as const)));
