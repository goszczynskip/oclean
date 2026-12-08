// One "always keep" list per driver (owner decision 2026-12-05), laws K1–K3. K1: ignoring an owner
// puts the entry naming it in its driver's keep list, and the owner reads kept by config.json,
// listed; un-ignoring takes that entry out and the file means what it meant without it (a glob of
// repos.keep still keeps it, unlisted). K2: an app kept (apps.keep or a hold) is never planned for
// removal: its Delete is withheld, saying it is kept. K3: the panel puts every kept owner, and only
// those, in its category's Kept group, locked with the server's reason and no Ignore; no preset or
// category tick ever picks one of its actions.
import { array, boolean, constantFrom, record, subarray } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { expand } from "../../src/domain/config.ts";
import type { ConfigFile } from "../../src/domain/configFile.ts";
import { keepEntryOf, listsEntry, withKeepEntry } from "../../src/domain/keepList.ts";
import { AbsolutePath, BundleId } from "../../src/domain/primitives.ts";
import { keptOwner } from "../../src/engine/kept.ts";
import { meaningOf } from "../../src/store/config.ts";
import type { MeasureItem } from "../../plugin/src/rpc.ts";
import { categoryTree } from "../../plugin/src/gui/disk/tree/build.ts";
import { chosenOf } from "../../plugin/src/gui/disk/tree/figures.ts";
import { EMPTY_PICK } from "../../plugin/src/gui/disk/tree/pick.ts";
import { applyPreset, presetsOf } from "../../plugin/src/gui/disk/tree/presets.ts";
import { toggleCategory } from "../../plugin/src/gui/disk/tree/ticks.ts";
import { leavesOf } from "../../plugin/src/gui/disk/tree/types.ts";
import { everyApp, surveyed } from "../support/appFootprint.ts";
import { app } from "../support/diskTree.ts";
import { configFile } from "../support/world.ts";
import { DAY_SECONDS } from "../../src/domain/primitives.ts";

const HOME = AbsolutePath.make("/Users/o");

const byText = (a: string, b: string) => a.localeCompare(b);
const byFirst = (
  a: readonly [string, ...Array<unknown>],
  b: readonly [string, ...Array<unknown>],
) => byText(a[0], b[0]);
const at = expand(HOME);

// ---- K1: ignore ⇔ in the driver's keep list -------------------------------------------------

const KEYS = [
  "appFootprint/com.figma.Desktop",
  "appFootprint/com.tinyspeck.slackmacgap",
  `repos/${HOME}/Workspace/app`,
  `repos/${HOME}/Workspace/client-a`,
  "repos//Volumes/x/repo",
  "docker/desktop",
  "docker/colima:default",
  "homebrew/cache",
] as const;

const roundTripArb = record({
  key: constantFrom(...KEYS),
  // The file names it already, as `~/…` or written out.
  listed: boolean(),
  absolute: boolean(),
  // repos.keep has a glob that takes ~/Workspace/client-*.
  glob: boolean(),
});

interface RoundTrip {
  readonly key: (typeof KEYS)[number];
  readonly listed: boolean;
  readonly absolute: boolean;
  readonly glob: boolean;
}

const fileOf = (plan: RoundTrip): ConfigFile => {
  const base: ConfigFile = {
    ...configFile,
    apps: { ...configFile.apps, keep: [] },
    repos: { ...configFile.repos, keep: plan.glob ? ["~/Workspace/client-*"] : [] },
  };
  const entry = keepEntryOf(plan.key, HOME);
  if (!plan.listed || entry === null) return base;
  const value = plan.absolute ? at(entry.value) : entry.value;
  return withKeepEntry(base, { ...entry, value }, true, at);
};

const driveRoundTrip = (plan: RoundTrip, observe: (checkpoint: string, value: unknown) => void) => {
  const before = fileOf(plan);
  const entry = keepEntryOf(plan.key, HOME);
  if (entry === null) {
    observe("unkeepable", plan.key.slice(0, plan.key.indexOf("/")));
    return;
  }
  const on = withKeepEntry(before, entry, true, at);
  observe("ignored", {
    kept: keptOwner(on, HOME, [])(plan.key),
    listed: listsEntry(on, entry, at),
  });
  const off = withKeepEntry(on, entry, false, at);
  const without = withKeepEntry(before, entry, false, at);
  observe("un-ignored", {
    kept: keptOwner(off, HOME, [])(plan.key)?.by ?? null,
    listed: listsEntry(off, entry, at),
    sameMeaning: meaningOf(off) === meaningOf(without),
  });
};

const globbed = (plan: RoundTrip) => plan.glob && plan.key.includes("/Workspace/client-");

const owedRoundTrip = (plan: RoundTrip): Readonly<Record<string, unknown>> => {
  const driver = plan.key.slice(0, plan.key.indexOf("/"));
  if (driver === "homebrew") return { unkeepable: driver };
  const section = driver === "appFootprint" ? "apps" : driver;
  return {
    ignored: {
      kept: { by: "Config", reason: `kept by ${section}.keep in config.json`, listed: true },
      listed: true,
    },
    "un-ignored": { kept: globbed(plan) ? "Config" : null, listed: false, sameMeaning: true },
  };
};

const ROUND_TRIP_LAW =
  "K1 ignoring an owner whose driver has a keep list puts the entry naming it there, and it reads kept by that list, listed; un-ignoring takes the entry out (however it was spelled), and the file means what it meant without it; only a glob of repos.keep still keeps it; an owner of a driver without a keep list has no entry";

const checkRoundTrip = (
  plan: RoundTrip,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const owed = owedRoundTrip(plan);
  for (const { checkpoint, value } of observations) {
    const verdict = differs(checkpoint, ROUND_TRIP_LAW, value, owed[checkpoint]);
    if (verdict !== undefined) return verdict;
  }
  return pass;
};

oracleProperty<RoundTrip, null>({
  id: "keepList-roundTrip",
  law: {
    statement: ROUND_TRIP_LAW,
    authority:
      "owner decision 2026-12-05 (one keep list: the global ignore goes; the panel's Ignore adds the owner to its driver's section keep, un-ignore removes it; settings edit the same list)",
    limits:
      "Two apps, three repositories (one under a glob, one outside the home folder), two Docker engines and one owner of a driver without a keep list; holds are K2's",
  },
  owns: [
    "src/domain/keepList.ts#keepEntryOf",
    "src/domain/keepList.ts#withKeepEntry",
    "src/domain/keepList.ts#listsEntry",
    "src/engine/kept.ts#keptOwner",
  ],
  histories: { arbitrary: roundTripArb, runs: 200, fixedSeeds: [1, 2], fixed: [] },
  model: () => null,
  driver: recording(driveRoundTrip),
  check: (history, observations) =>
    thrownVerdict(observations) ?? checkRoundTrip(history, observations),
});

// ---- K2: a kept app is never planned for removal --------------------------------------------

const ids = everyApp.map((one) => one.bundleId);

const engineArb = record({
  keep: subarray(ids, { maxLength: 4 }),
  held: subarray(ids, { maxLength: 3 }),
});

interface EngineHistory {
  readonly keep: ReadonlyArray<BundleId>;
  readonly held: ReadonlyArray<BundleId>;
}

const keyOf = (bundleId: string) => bundleId.toLowerCase();

const driveEngine = async (
  plan: EngineHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const found = await surveyed({
    policy: { keep: plan.keep, held: plan.held, unusedFor: DAY_SECONDS },
  });
  for (const bundleId of new Set([...plan.keep, ...plan.held])) {
    const mine = found.proposals.filter((one) => keyOf(one.owner.key) === keyOf(bundleId));
    observe(bundleId, {
      uninstall: mine.some((one) => one.kind === "Uninstall"),
      withheld: mine.flatMap((one) =>
        one.kind === "UninstallWithheld" && one.effect._tag === "ReportOnly"
          ? [one.effect.hint]
          : [],
      ),
    });
  }
};

const ENGINE_LAW =
  "K2 an app apps.keep names, or a hold keeps, is never planned for removal: no Uninstall is proposed for it, and its Delete is withheld saying it is kept (apps.keep first, then the hold)";

const checkEngine = (
  plan: EngineHistory,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  for (const { checkpoint, value } of observations) {
    const reason = plan.keep.includes(checkpoint as BundleId)
      ? "kept by apps.keep in config.json"
      : "kept (hold)";
    const seen = value as { uninstall: boolean; withheld: ReadonlyArray<string> };
    const verdict = differs(
      checkpoint,
      ENGINE_LAW,
      { uninstall: seen.uninstall, withheld: seen.withheld.slice(0, 1) },
      { uninstall: false, withheld: seen.withheld.length === 0 ? [] : [reason] },
    );
    if (verdict !== undefined) return verdict;
  }
  return pass;
};

oracleProperty<EngineHistory, null>({
  id: "keepList-neverPlanned",
  law: {
    statement: ENGINE_LAW,
    authority:
      "owner decision 2026-12-05 (a kept owner is never planned for removal; kept by <driver>.keep or a hold); src/engine/withheld.ts keptReason",
    limits:
      "The apps of tests/support/appFootprint.ts, every one unused; an app the inventory does not offer an Uninstall for at all (a helper inside another) shows no withheld Delete either, so only an Uninstall is owed absent there",
  },
  owns: ["src/engine/drivers/appFootprint/uninstall.ts#uninstallAction"],
  histories: {
    arbitrary: engineArb,
    runs: 25,
    fixedSeeds: [1],
    fixed: [
      {
        name: "Writer kept, Sheets held",
        history: { keep: [ids[0] ?? BundleId.make("a.b")], held: [ids[2] ?? BundleId.make("a.c")] },
      },
    ],
  },
  model: () => null,
  driver: recording(driveEngine),
  check: (history, observations) =>
    thrownVerdict(observations) ?? checkEngine(history, observations),
});

// ---- K3: the panel's Kept group --------------------------------------------------------------

const KEPT = [
  null,
  { by: "Config", reason: "kept by apps.keep in config.json", listed: true },
  { by: "Hold", reason: "kept (hold)", listed: false },
  {
    by: "Running",
    reason: "/Applications/OpenCode.app holds the running OpenCode (x)",
    listed: false,
  },
] as const;

const panelArb = array(record({ kept: constantFrom(0, 0, 1, 2, 3), keepable: boolean() }), {
  minLength: 1,
  maxLength: 6,
});

type PanelHistory = ReadonlyArray<{ readonly kept: number; readonly keepable: boolean }>;

const itemsOf = (plan: PanelHistory): ReadonlyArray<MeasureItem> =>
  plan.map((one, index) =>
    app(`appFootprint/app${index}`, `App ${index}`, {
      kept: KEPT[one.kept] ?? null,
      keepable: one.keepable,
    }),
  );

const drivePanel = (plan: PanelHistory, observe: (checkpoint: string, value: unknown) => void) => {
  const items = itemsOf(plan);
  const tree = categoryTree("Apps", items, { now: 0, tools: [], keptOf: (item) => item.kept });
  observe("groups", {
    roots: tree.roots.map((root) => root.label).toSorted(byText),
    kept: tree.kept
      .map((owner) => [owner.label, owner.kept?.reason ?? null, owner.ignoreKey] as const)
      .toSorted(byFirst),
  });
  const keptActions = new Set(tree.kept.flatMap((owner) => leavesOf(owner).map((leaf) => leaf.id)));
  const picks = [
    toggleCategory(EMPTY_PICK, tree),
    ...presetsOf(tree).map((preset) => applyPreset(EMPTY_PICK, tree, preset.id)),
  ];
  observe(
    "picked kept",
    picks.flatMap((pick) => chosenOf(pick, [tree]).filter((one) => keptActions.has(one.id))),
  );
};

const PANEL_LAW =
  "K3 every owner the server says is kept (its keep list, a hold, or what runs), and only those, is in its category's Kept group, with the server's reason and no Ignore; every other owner is in the list; no category tick or preset picks an action of a kept owner";

const owedPanel = (plan: PanelHistory) => {
  const items = itemsOf(plan);
  return {
    groups: {
      roots: items
        .filter((item) => item.kept === null)
        .map((item) => item.label)
        .toSorted(byText),
      kept: items
        .flatMap((item) =>
          item.kept === null ? [] : [[item.label, item.kept.reason, null] as const],
        )
        .toSorted(byFirst),
    },
    "picked kept": [],
  } as Readonly<Record<string, unknown>>;
};

oracleProperty<PanelHistory, null>({
  id: "keepList-keptGroup",
  law: {
    statement: PANEL_LAW,
    authority:
      "owner decisions 2026-12-05 (kept owners show a lock with the reason as its tip, moved to the end of their category into a greyed, collapsed Kept group; kept-class reasons: config keep, hold, running install; the panel only displays the engine's classification)",
    limits:
      "Apps of one shape (caches, offline copies, uninstall); the lock itself and the collapsed group are drawn by tree/TreeRow.tsx and tree/KeptGroup.tsx (e2e scenario keep)",
  },
  owns: ["plugin/src/gui/disk/tree/build.ts#categoryTree"],
  histories: { arbitrary: panelArb, runs: 200, fixedSeeds: [1, 2], fixed: [] },
  model: () => null,
  driver: recording(drivePanel),
  check: (history, observations) => {
    const thrown = thrownVerdict(observations);
    if (thrown !== null) return thrown;
    const owed = owedPanel(history);
    for (const { checkpoint, value } of observations) {
      const verdict = differs(checkpoint, PANEL_LAW, value, owed[checkpoint]);
      if (verdict !== undefined) return verdict;
    }
    return pass;
  },
});
