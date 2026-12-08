// Preparing apps for a cleanup (laws P1–P5, owner report and decision 2026-12-05: apps did not
// close, the panel asked to quit OpenCode itself, and the run was refused only after the owner
// agreed to close them): on a measured world of three apps' caches (one with no profile, Docker
// Desktop and Tailscale), each not running, running as an app, as a background helper its Quit does
// not end, or as the host that runs the cleanup, a preflight over a fresh measurement asks once for
// every app to close (P2), never names the host (its steps are left out, saying why: P4), asks
// nothing for what the app's profile lets run (P3), and a measurement no run may start from is
// refused before anything is probed or asked (P5); answering the one ask closes each app only as
// its profile says, in its profile's order, and nothing else (P1). The ask lists each app it names
// (name, bundle, a short note where closing matters) and the answer says how each went (P6, owner
// decision 2026-12-06: the panel lists the apps with a status each).
import { boolean, constantFrom, record, uniqueArray } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { Effect } from "effect";
import { AbsolutePath, MeasureSnapshotId } from "../../src/domain/primitives.ts";
import { notRunning } from "../../src/engine/drivers/appFootprint/appActions.ts";
import { indexInventory } from "../../src/engine/drivers/appFootprint/appIndex.ts";
import { ClearCaches, ResetApp } from "../../src/engine/drivers/appFootprint/facts.ts";
import { needOf, profileOf } from "../../src/engine/drivers/appFootprint/profiles.ts";
import type { Launch, ProcessLine } from "../../src/engine/guardEval.ts";
import type { QuitOutcome } from "../../src/system/AppControl.ts";
import { answerAsk } from "../../src/workflows/asks.ts";
import { preflight } from "../../src/workflows/blockers.ts";
import { measure } from "../../src/workflows/measure.ts";
import { bundle } from "../support/appFootprint.ts";
import { HOME, measured } from "../support/constants.ts";
import { fakeDriver } from "../support/drivers.ts";
import { passingProbes } from "../support/engine.ts";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { makeWorld, START } from "../support/world.ts";

const APPS = {
  Paintbox: { id: "dev.fixture.paintbox", driver: "devToolData" },
  Docker: { id: "com.docker.docker", driver: "homebrew" },
  Tailscale: { id: "io.tailscale.ipn.macsys", driver: "packageManagers" },
} as const;
type AppName = keyof typeof APPS;

// How it runs now: not at all, as an app (its Quit ends it), as a background helper of it (its
// Quit does not), or as the host the cleanup runs in.
type Runs = "none" | "app" | "background" | "host";

interface Plan {
  readonly apps: ReadonlyArray<{ readonly name: AppName; readonly runs: Runs }>;
  readonly kind: "ClearCaches" | "ResetApp";
  // Taken longer ago than a run may start from.
  readonly stale: boolean;
  // How each closing way ends.
  readonly outcome: QuitOutcome["_tag"];
  readonly answer: boolean;
}

const historyArb = record({
  apps: uniqueArray(
    record({
      name: constantFrom<AppName>("Paintbox", "Docker", "Tailscale"),
      runs: constantFrom<Runs>("none", "app", "background", "host"),
    }),
    { minLength: 1, maxLength: 3, selector: (one) => one.name },
  ),
  kind: constantFrom<Plan["kind"]>("ClearCaches", "ResetApp"),
  stale: constantFrom(false, false, false, true),
  outcome: constantFrom<QuitOutcome["_tag"]>("Quit", "Asking", "StillRunning", "NotPermitted"),
  answer: boolean(),
});

const pathOf = (name: AppName) => AbsolutePath.make(`/Applications/${name}.app`);
const cacheOf = (name: AppName) => AbsolutePath.make(`${HOME}/Library/Caches/${APPS[name].id}`);
const actionOf = (name: AppName) => `${APPS[name].driver}/${name}/ClearCache/${cacheOf(name)}`;

const kindOf = (plan: Plan) => (plan.kind === "ClearCaches" ? ClearCaches : ResetApp);

const launchOf = (name: AppName, runs: Exclude<Runs, "none">): Launch => {
  if (runs === "app") return { _tag: "App", bundle: pathOf(name) };
  if (runs === "host") return { _tag: "Host", name: "OpenCode" };
  return { _tag: "Background", kind: "SystemExtension", app: name };
};

const lineOf = (name: AppName, runs: Exclude<Runs, "none">, pid: number): ProcessLine => ({
  pid,
  name: runs === "background" ? `${APPS[name].id}.helper` : name,
  args:
    runs === "background"
      ? `/Library/SystemExtensions/X/${APPS[name].id}.helper`
      : `${pathOf(name)}/Contents/MacOS/${name}`,
  launch: launchOf(name, runs),
});

const drive = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const env = await makeWorld();
  try {
    const installed = plan.apps.map((one) => bundle(APPS[one.name].id, one.name));
    const index = indexInventory({ bundles: installed, complete: true });
    env.world.file = { ...env.world.file, sources: { caches: true, packages: true } };
    env.world.engine.drivers = plan.apps.map((one, at) =>
      fakeDriver(APPS[one.name].driver, [{ path: cacheOf(one.name), key: one.name }], {
        guards: notRunning(installed[at]!, index, kindOf(plan)),
      }),
    );
    for (const one of plan.apps) env.world.engine.sizes.set(cacheOf(one.name), measured(5_000));
    env.world.engine.host = { home: HOME, trashed: [] };
    const view = await env.run(measure);
    if (plan.stale) await env.at(START + 30 * 3600);
    let probed = 0;
    const lines = plan.apps.flatMap((one, at) =>
      one.runs === "none" ? [] : [lineOf(one.name, one.runs, 10 + at)],
    );
    env.world.engine.probes = {
      ...passingProbes,
      processes: Effect.sync(() => {
        probed += 1;
        return lines;
      }),
      bundleIdAt: (path) =>
        Effect.succeed(plan.apps.find((one) => pathOf(one.name) === path)?.name ?? null).pipe(
          Effect.map((name) => (name === null ? null : APPS[name].id)),
        ),
    };
    env.world.bundlePathOf = (id) => {
      const found = plan.apps.find((one) => APPS[one.name].id === id);
      return found === undefined ? null : pathOf(found.name);
    };
    env.world.quitting = () => ({ _tag: plan.outcome }) as QuitOutcome;
    const snapshot = MeasureSnapshotId.make(view.snapshot);
    const found = await env.run(
      preflight(
        snapshot,
        plan.apps.map((one) => actionOf(one.name)),
      ),
    );
    observe("preflight", {
      refused: found.refusal !== null,
      probed: probed > 0,
      asks: found.asks.map((ask) => ({ id: ask.id, steps: [...ask.steps].toSorted() })),
      withheld: found.withheld.flatMap((one) => one.actions).toSorted(),
      named: found.asks.map((ask) => `${ask.title} ${ask.detail}`).join(" "),
      listed: found.asks.find((ask) => ask.id.startsWith("blocker:apps:"))?.apps ?? [],
    });
    const apps = found.asks.find((ask) => ask.id.startsWith("blocker:apps:"));
    if (plan.answer && apps !== undefined) {
      const answered = await env.run(answerAsk({ run: null, ask: apps.id, option: "resolve" }));
      observe("answered", {
        controlled: env.world.controlled,
        message: answered.message,
        outcomes: (answered.apps ?? []).map(({ bundleId, outcome }) => ({ bundleId, outcome })),
      });
    } else {
      observe("answered", { controlled: env.world.controlled, message: null, outcomes: [] });
    }
  } finally {
    await env.dispose();
  }
};

// ---- the model -------------------------------------------------------------------------

const needFor = (plan: Plan, name: AppName) => needOf(profileOf([APPS[name].id]), kindOf(plan));

// The apps the one ask names: those running as an app.
const toClose = (plan: Plan) =>
  plan.apps
    .filter((one) => one.runs === "app")
    .toSorted((a, b) => (APPS[a.name].id < APPS[b.name].id ? -1 : 1));

// What answering does to each app: its profile's ways in order, until one closes it or it asks.
const ways = (plan: Plan, name: AppName) => {
  const id = APPS[name].id;
  const said: Array<string> = [];
  for (const way of profileOf([id]).close) {
    said.push(`${way._tag === "Quit" ? "quit" : "command"} ${id}`);
    if (plan.outcome === "Quit" || plan.outcome === "Asking") break;
  }
  return said;
};

// How asking an app to close went, as the panel's row of it says.
const OUTCOME: Record<QuitOutcome["_tag"], string> = {
  Quit: "Closed",
  Asking: "Asking",
  StillRunning: "StillRunning",
  NotPermitted: "NotPermitted",
  Refused: "Refused",
};

const expected = (plan: Plan) => {
  if (plan.stale) {
    return {
      refused: true,
      probed: false,
      asks: [],
      withheld: [],
      controlled: {},
      listed: [],
      outcomes: [],
    };
  }
  const closing = toClose(plan);
  const appsAsk =
    closing.length === 0
      ? []
      : [
          {
            id: `blocker:apps:${closing.map((one) => APPS[one.name].id).join(",")}`,
            steps: closing.map((one) => actionOf(one.name)).toSorted(),
          },
        ];
  const helpers = plan.apps
    .filter((one) => one.runs === "background" && needFor(plan, one.name) === "Closed")
    .map((one) => ({
      id: `blocker:${APPS[one.name].driver}:process:${APPS[one.name].id}.helper`,
      steps: [actionOf(one.name)],
    }));
  return {
    refused: false,
    probed: true,
    asks: [...appsAsk, ...helpers],
    withheld: plan.apps
      .filter((one) => one.runs === "host")
      .map((one) => actionOf(one.name))
      .toSorted(),
    controlled: byApp(plan.answer ? closing.flatMap((one) => ways(plan, one.name)) : []),
    listed: closing.map((one) => ({
      bundleId: APPS[one.name].id,
      name: one.name,
      bundle: pathOf(one.name),
      note: profileOf([APPS[one.name].id]).note,
    })),
    outcomes: plan.answer
      ? closing.map((one) => ({ bundleId: APPS[one.name].id, outcome: OUTCOME[plan.outcome] }))
      : [],
  };
};

// Asks in no particular order (the apps ask names its apps in a fixed one).
const byId = <A extends { readonly id: string }>(asks: ReadonlyArray<A>) =>
  asks.toSorted((a, b) => (a.id < b.id ? -1 : 1));

// Each app's calls in the order made; apps close side by side, so only each one's order counts.
const byApp = (calls: ReadonlyArray<string>) =>
  Object.fromEntries(
    [...Map.groupBy(calls, (call) => call.split(" ")[1] ?? "")].toSorted(([a], [b]) =>
      a < b ? -1 : 1,
    ),
  );

const seen = (observations: ReadonlyArray<{ checkpoint: string; value: unknown }>, at: string) =>
  observations.find((one) => one.checkpoint === at)?.value as Record<string, unknown>;

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const before = seen(observations, "preflight");
  const after = seen(observations, "answered");
  const owed = expected(plan);
  return (
    differs(
      "preflight",
      "P5 a measurement no run may start from is refused before anything is probed or asked",
      [before["refused"], before["probed"]],
      [owed.refused, owed.probed],
    ) ??
    differs(
      "preflight",
      "P4 the host is never asked to close: what needs it closed is left out, saying why",
      [before["withheld"], String(before["named"]).includes("OpenCode")],
      [owed.withheld, false],
    ) ??
    differs(
      "preflight",
      "P2 every app to close is in one ask; P3 nothing is asked for what the app's profile lets run",
      byId(before["asks"] as ReadonlyArray<{ id: string }>),
      byId(owed.asks),
    ) ??
    differs(
      "answered",
      "P1 an app is closed only as its profile says, in its order; nothing else is closed",
      byApp(after["controlled"] as ReadonlyArray<string>),
      owed.controlled,
    ) ??
    differs(
      "preflight",
      "P6 the apps ask lists each app it names: its name, where it runs from (its icon), what closing it does in a few words where that matters",
      before["listed"],
      owed.listed,
    ) ??
    differs(
      "answered",
      "P6 answering says how asking each app went, for its row",
      after["outcomes"],
      owed.outcomes,
    ) ??
    pass
  );
};

const ONE: Omit<Plan, "apps"> = {
  kind: "ClearCaches",
  stale: false,
  outcome: "Quit",
  answer: true,
};

const one = (name: AppName, runs: Runs, more: Partial<Plan> = {}): Plan =>
  Object.assign({}, ONE, { apps: [{ name, runs }] }, more);

const FIXED: ReadonlyArray<{ readonly name: string; readonly history: Plan }> = [
  {
    name: "three apps running: one ask, each closed its own way",
    history: {
      apps: [
        { name: "Paintbox", runs: "app" },
        { name: "Docker", runs: "app" },
        { name: "Tailscale", runs: "app" },
      ],
      kind: "ClearCaches",
      stale: false,
      outcome: "StillRunning",
      answer: true,
    },
  },
  { name: "the host is never asked", history: one("Paintbox", "host") },
  {
    name: "Tailscale's extension may stay for its caches",
    history: one("Tailscale", "background"),
  },
  {
    name: "but not for a reset",
    history: one("Tailscale", "background", { kind: "ResetApp" }),
  },
  { name: "stale: nothing probed, nothing asked", history: one("Docker", "app", { stale: true }) },
];

oracleProperty<Plan, null>({
  id: "prepare",
  law: {
    statement:
      "For any of three apps (no profile, Docker Desktop, Tailscale) not running, running as an app, as a background helper its Quit does not end, or as the host the cleanup runs in, and either kind of step: a measurement no run may start from is refused before anything is probed or asked (P5); otherwise the host is never asked to close and what needs it closed is left out, saying why (P4), every app to close is in one ask (P2), what the app's profile lets run is never asked (P3), and answering the one ask closes each app only as its profile says, in its order, and nothing else (P1); the ask lists each app it names and the answer says how each went (P6)",
    authority:
      "owner report and decisions 2026-12-05: apps did not close and the run was refused only after consent; never ask to quit the host; what counts as running must match what Quit ends; each app's cleaning profile owns how it is prepared, the engine only calls it; one ask for all apps, prepared together, each with its outcome",
    limits:
      "Three apps with one process each, of one fake driver each; closing ways answer alike (the per-app words are example tests in tests/run-parts.test.ts); the profiles' own data (which kinds need what) is read from profiles.ts, not restated",
  },
  owns: [
    "src/workflows/prepare.ts#prepareApps",
    "src/workflows/askDerive.ts#blockerAsks",
    "src/engine/blockers.ts#blockersOf",
    "src/engine/drivers/appFootprint/appActions.ts#notRunning",
  ],
  histories: { arbitrary: historyArb, runs: 80, fixedSeeds: [1], fixed: FIXED },
  model: () => null,
  driver: recording(drive),
  check: (history, observations) => thrownVerdict(observations) ?? check(history, observations),
});
