// The Disk panel's pick against the server (laws L1–L5, L7, L8, approved by
// the owner on 2026-12-04; W3, P1–P3 and L5's Y as the owner decided on
// 2026-12-05): on generated measurements and click histories, what Clean
// sends is what the server runs, the panel's stops are the server's (a way
// withheld shown greyed, with the server's reason), a whole removal takes
// what is under it once, only a segment (an owner's or its category's) takes
// an owner whole, a category's depth puts every owner at its nearest stop,
// and every figure is the server's count.
import { type Arbitrary, array, constantFrom, nat, option, record, string } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { type Click, drive, type Plan } from "../support/oracle/panelDriver.ts";
import {
  categoryTick,
  couldOf,
  EMPTY,
  enabled,
  leavesOf,
  type ModelOwner,
  modeOf,
  type Op,
  rootTick,
  sentOf,
  type ServerStop,
  type State,
  step,
  type GroupRow,
  groupTick,
} from "../support/oracle/panelModel.ts";
import { type Draft, draftsArb, type SpecOwner, specsOf } from "../support/oracle/owners.ts";
import { removalOf, runnable, settle } from "../support/oracle/settle.ts";
import { FIXED } from "../support/oracle/panelFixed.ts";
import { categoryDepths, showsWhatIsWithheld } from "../support/oracle/panelDepths.ts";
import {
  cleanWords,
  figuresAgree,
  hintOf,
  READING,
  type RowFigure,
} from "../support/oracle/panelFigures.ts";

const clickArb: Arbitrary<Click> = record({
  k: constantFrom("stop", "tick", "tick", "cat", "wt", "ignore", "preset"),
  a: nat(80),
  b: nat(3),
  target: option(string({ maxLength: 40 }), { nil: undefined }),
});

interface History {
  readonly drafts: ReadonlyArray<Draft>;
  readonly clicks: ReadonlyArray<Click>;
}

const historyArb: Arbitrary<History> = record({
  drafts: draftsArb,
  clicks: array(clickArb, { maxLength: 8 }),
});

// A stop as the panel shows it.
interface PanelStop {
  readonly id: string;
  readonly label: string;
  readonly actions: ReadonlyArray<string>;
  readonly whole: boolean;
  readonly destructive: boolean;
  readonly frees: number;
  readonly complete: boolean;
  readonly blocked: string | null;
}

// The server's label and whether it removes something for good, per stop.
type Words = ReadonlyArray<readonly [string, boolean]>;

interface Described {
  readonly key: string;
  readonly stops: ReadonlyArray<ServerStop>;
  readonly words: Words;
  readonly panel: ReadonlyArray<PanelStop>;
  readonly standalone: boolean;
  readonly row: GroupRow;
  // Which of its segments cannot be picked, and what its "?" says.
  readonly disabled: ReadonlyArray<boolean>;
  readonly tip: ReadonlyArray<readonly [string, string]>;
}

interface Shown {
  readonly sel: ReadonlyArray<string>;
  readonly sent: ReadonlyArray<string>;
  readonly server: ReadonlyArray<string> | string;
  readonly x: number;
  readonly xAtLeast: boolean;
  readonly y: number;
  readonly yAtLeast: boolean;
  readonly button: string;
  readonly clean: boolean;
  readonly hint: string;
  readonly forGood: number;
  readonly picked: boolean;
  readonly modes: ReadonlyArray<readonly [string, string]>;
  readonly rootTicks: ReadonlyArray<readonly [string, string]>;
  readonly categoryTicks: ReadonlyArray<string>;
  readonly presets: ReadonlyArray<{
    readonly positions: ReadonlyArray<readonly [string, string]>;
    readonly lit: string | null;
  }>;
  readonly groupTicks: ReadonlyArray<{
    readonly owner: string;
    readonly group: GroupRow;
    readonly tick: string;
  }>;
  readonly listed: ReadonlyArray<{
    readonly label: string;
    readonly of: { readonly row: string; readonly owner: string; readonly alone: boolean } | null;
  }>;
  readonly worktrees: ReadonlyArray<{
    readonly row: GroupRow;
    readonly lit: number | null;
    readonly stops: ReadonlyArray<ServerStop>;
    readonly panel: ReadonlyArray<PanelStop>;
    readonly words: Words;
  }>;
  readonly figures: ReadonlyArray<RowFigure>;
  readonly atStop: ReadonlyArray<{
    readonly owner: string;
    readonly gui: ReadonlyArray<string>;
    readonly server: ReadonlyArray<string> | null;
  }>;
}

const sorted = (ids: Iterable<string>) => [...ids].toSorted();

const modelOwners = (specs: ReadonlyArray<SpecOwner>, described: ReadonlyArray<Described>) =>
  new Map(
    described.flatMap((one) => {
      const spec = specs.find((owner) => owner.key === one.key);
      return spec === undefined ? [] : [[one.key, { spec, ...one } satisfies ModelOwner] as const];
    }),
  );

// ---- the laws at one state --------------------------------------------------------------

const sendsWhatRuns = (owners: ReadonlyArray<ModelOwner>, state: State, shown: Shown) =>
  differs(
    "state",
    "L1 Clean sends exactly what the server runs, each once",
    sorted(shown.sent),
    sorted(new Set(shown.sent)),
  ) ??
  differs(
    "state",
    "L1 Clean sends exactly what the server runs, each once",
    sorted(shown.sent),
    typeof shown.server === "string" ? shown.server : sorted(shown.server),
  ) ??
  differs(
    "state",
    "L2 a whole removal takes what is under it: what is taken is not sent",
    sorted(shown.sent),
    sorted(sentOf(owners, state)),
  );

const atStopSendsTheStop = (
  owners: ReadonlyMap<string, ModelOwner>,
  state: State,
  shown: Shown,
) => {
  for (const owner of owners.values()) {
    if (owner.standalone || owner.stops.length === 0 || modeOf(owner, state) !== "stop") continue;
    const found = shown.atStop.find((one) => one.owner === owner.spec.key);
    const want = sorted(
      settle(owner.spec, new Set(leavesOf(owner).filter((id) => state.sel.has(id)))),
    );
    const verdict =
      differs(
        "state",
        "L1 an owner at a stop sends the server's expansion of that stop",
        found?.gui ?? null,
        want,
      ) ??
      differs(
        "state",
        "L1 an owner at a stop sends the server's expansion of that stop",
        found?.server ?? null,
        want,
      );
    if (verdict !== undefined) return verdict;
  }
  return null;
};

const barWords = (owners: ReadonlyArray<ModelOwner>, state: State, shown: Shown) => {
  const sent = new Set(sentOf(owners, state));
  const kept = owners.filter((owner) => runnable(owner.spec).some((one) => sent.has(one.id)));
  const lost = owners
    .flatMap((owner) => runnable(owner.spec))
    .filter((one) => sent.has(one.id) && one.lost);
  return differs(
    "state",
    "L3 the bar says what is picked, in how many categories, how many remove for good, and Clean is on only with something to send",
    { hint: shown.hint, forGood: shown.forGood, picked: shown.picked, clean: shown.clean },
    {
      hint: hintOf(sent.size, new Set(kept.map((owner) => owner.spec.category)).size),
      forGood: lost.length,
      picked: state.sel.size > 0,
      clean: sent.size > 0,
    },
  );
};

const countsEachByteOnce = (owners: ReadonlyArray<ModelOwner>, state: State, shown: Shown) => {
  const sent = new Set(sentOf(owners, state));
  const kept = owners.flatMap((owner) => runnable(owner.spec)).filter((one) => sent.has(one.id));
  const x = kept.reduce((total, one) => total + (one.frees ?? 0), 0);
  const xAtLeast = kept.some((one) => one.frees === null);
  const could = owners.map((owner) => couldOf(owner));
  const y = could.reduce((total, one) => total + one.bytes, 0);
  const yAtLeast = could.some((one) => !one.known);
  return (
    differs(
      "state",
      "L2 Clean X counts each byte once",
      [shown.x, shown.xAtLeast],
      [x, xAtLeast],
    ) ??
    differs(
      "state",
      "L5 Y is the most every row could free by any of its ways (each at its deepest, each byte once, a withheld way never), whatever is picked",
      [shown.y, shown.yAtLeast],
      [y, yAtLeast],
    ) ??
    differs(
      "state",
      "L5 Clean X of Y in its words, at least (≥) where only a tool knows",
      shown.button,
      cleanWords(x, y, { x: xAtLeast, y: yAtLeast }),
    )
  );
};

const onlyASegmentTakesAnOwnerWhole = (
  owners: ReadonlyArray<ModelOwner>,
  state: State,
  shown: Shown,
) => {
  const whole = owners.flatMap((owner) => {
    const removal = removalOf(owner.spec);
    return removal !== undefined &&
      shown.sel.includes(removal.id) &&
      !state.segmentWhole.has(owner.spec.key)
      ? [removal.id]
      : [];
  });
  return differs(
    "state",
    "L3 no whole removal of an owner without a click on its segment, or its category's whole depth",
    whole,
    [],
  );
};

const worktreeLit = (row: GroupRow, stops: ReadonlyArray<ServerStop>, sel: ReadonlySet<string>) => {
  const whole = stops.findIndex((stop) => stop.whole);
  if (whole !== -1 && stops[whole]?.actions.some((id) => sel.has(id))) return whole;
  const ticked = row.leaves.filter((id) => sel.has(id));
  const at = stops.findIndex(
    (stop) =>
      !stop.whole &&
      stop.actions.length === ticked.length &&
      stop.actions.every((id) => ticked.includes(id)),
  );
  return at === -1 || ticked.length === 0 ? null : at;
};

const ticksAndModes = (
  owners: ReadonlyMap<string, ModelOwner>,
  state: State,
  shown: Shown,
  history: Plan,
) => {
  const list = [...owners.values()];
  const modes = list
    .filter((one) => !one.standalone && one.stops.length > 0)
    .map((one) => [one.spec.key, modeOf(one, state)]);
  const ticks = shown.rootTicks.map(([key]) => [
    key,
    owners.get(key) === undefined ? "?" : rootTick(owners.get(key) as ModelOwner, state),
  ]);
  const categories = [...new Set(history.owners.map((one) => one.category))].map((category) =>
    categoryTick(
      list.filter((one) => one.spec.category === category),
      state,
    ),
  );
  return (
    differs(
      "state",
      "L4 an owner is at its stop iff its ticked leaves are the stop's, out iff none, else mixed",
      sorted(shown.modes.map((one) => one.join(" "))),
      sorted(modes.map((one) => one.join(" "))),
    ) ??
    differs(
      "state",
      "L8 an owner's checkbox is ticked at its stop, partly when mixed",
      sorted(shown.rootTicks.map((one) => one.join(" "))),
      sorted(ticks.map((one) => one.join(" "))),
    ) ??
    differs(
      "state",
      "L8 a category's checkbox: all when every owner it can put in is, some when any is",
      shown.categoryTicks,
      categories,
    ) ??
    differs(
      "state",
      "L8 a layer's or worktree's checkbox: all when its whole removal or every part is taken, some when any is",
      shown.groupTicks.map((one) => one.tick),
      shown.groupTicks.map((one) => {
        const owner = owners.get(one.owner);
        return owner === undefined ? "?" : groupTick(owner, one.group, state.sel);
      }),
    )
  );
};

// The confirm ask lists each action Clean sends by its item and its row.
const listsEachByItsOwner = (shown: Shown) =>
  differs(
    "state",
    "L3 Clean lists each action it sends by its owner and what is done to it (the owner's one row by its owner alone)",
    shown.listed.map((one) => one.label),
    shown.listed.map(({ of }) => {
      if (of === null) return null;
      return of.alone ? of.row : `${of.owner}: ${of.row}`;
    }),
  );

// The server's stops as the panel must show them: in the server's words,
// each taking what it takes of the rows the group has.
const asShown = (
  stops: ReadonlyArray<ServerStop>,
  words: Words,
  row: GroupRow,
): ReadonlyArray<PanelStop> =>
  stops.map((stop, at) => ({
    id: stop.id,
    label: words[at]?.[0] ?? "",
    actions: sorted(stop.actions.filter((id) => row.leaves.includes(id))),
    whole: stop.whole,
    destructive: words[at]?.[1] ?? false,
    frees: stop.frees,
    complete: stop.complete,
    blocked: stop.blocked,
  }));

const SHOWS_THE_SERVERS =
  "L6 the panel shows the server's stops as the server sent them: each its words, what it takes of the rows, whether it removes whole or for good, what it frees";

const worktreesFollowTheirStops = (state: State, shown: Shown) => {
  for (const { row, lit, stops, panel, words } of shown.worktrees) {
    const verdict =
      differs("state", SHOWS_THE_SERVERS, panel, asShown(stops, words, row)) ??
      differs(
        "state",
        "L7 a worktree's segment lights its server stop that is ticked",
        lit,
        worktreeLit(row, stops, state.sel),
      );
    if (verdict !== undefined) return verdict;
  }
  return null;
};

const lawsAt = (
  owners: ReadonlyMap<string, ModelOwner>,
  state: State,
  shown: Shown,
  history: Plan,
): Verdict | null | undefined => {
  const list = [...owners.values()];
  return (
    differs(
      "state",
      "the pick follows the rule of each click (owner decisions 2026-12-04)",
      shown.sel,
      sorted(state.sel),
    ) ??
    sendsWhatRuns(list, state, shown) ??
    atStopSendsTheStop(owners, state, shown) ??
    countsEachByteOnce(list, state, shown) ??
    onlyASegmentTakesAnOwnerWhole(list, state, shown) ??
    ticksAndModes(owners, state, shown, history) ??
    categoryDepths(owners, state, shown.presets, history.owners) ??
    worktreesFollowTheirStops(state, shown) ??
    figuresAgree(owners, state, shown.figures) ??
    barWords(list, state, shown) ??
    listsEachByItsOwner(shown) ??
    (state.sel.size === 0 && shown.clean
      ? differs(
          "state",
          "L3 nothing is picked in advance: Clean is off with nothing ticked",
          shown.clean,
          false,
        )
      : undefined)
  );
};

// An owner stands as one row iff it is no app, has no graph, and its one
// action is every stop the server gave it.
const alone = (owner: ModelOwner) => {
  const [only, ...rest] = runnable(owner.spec);
  return (
    owner.spec.category !== "Apps" &&
    owner.spec.nodes.length === 0 &&
    only !== undefined &&
    rest.length === 0 &&
    owner.stops.length > 0 &&
    owner.stops.every(
      (stop) => !stop.whole && stop.actions.length === 1 && stop.actions[0] === only.id,
    )
  );
};

const showsTheServersStops = (described: ReadonlyArray<Described>) =>
  differs(
    "owners",
    SHOWS_THE_SERVERS,
    described.map((one) => one.panel),
    described.map((one) => (one.standalone ? [] : asShown(one.stops, one.words, one.row))),
  );

const standsAlone = (owners: ReadonlyMap<string, ModelOwner>) =>
  differs(
    "owners",
    "L8 an owner stands as one row iff its one action is every stop it has",
    [...owners.values()].map((one) => [one.spec.key, one.standalone]),
    [...owners.values()].map((one) => [one.spec.key, alone(one)]),
  );

interface Replay {
  owners: ReadonlyMap<string, ModelOwner>;
  state: State;
}

// One observation against the model; the model steps with each click made.
const judge = (
  history: Plan,
  replay: Replay,
  checkpoint: string,
  value: unknown,
): Verdict | null => {
  if (checkpoint === "owners") {
    const described = value as ReadonlyArray<Described>;
    replay.owners = modelOwners(history.owners, described);
    return (
      showsTheServersStops(described) ??
      showsWhatIsWithheld(described) ??
      standsAlone(replay.owners) ??
      null
    );
  }
  if (checkpoint === "reading") {
    return (
      differs("reading", "L5 until every category is read, Clean names no total", value, READING) ??
      null
    );
  }
  if (checkpoint === "state")
    return lawsAt(replay.owners, replay.state, value as Shown, history) ?? null;
  if (checkpoint !== "op") return null;
  const { op, enabled: shownEnabled } = value as { op: Op; enabled: boolean };
  const verdict = differs(
    "op",
    "L8 what a ticked whole removal takes cannot be clicked, nor a checkbox that puts nothing in; W3 nor a way its driver withholds",
    shownEnabled,
    enabled(replay.owners, replay.state, op),
  );
  if (verdict !== undefined) return verdict;
  if (shownEnabled) replay.state = step(replay.owners, replay.state, op);
  return null;
};

const check = (
  history: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const replay: Replay = { owners: new Map(), state: EMPTY };
  for (const { checkpoint, value } of observations) {
    const verdict = judge(history, replay, checkpoint, value);
    if (verdict !== null) return verdict;
  }
  return pass;
};

oracleProperty<History, null, Plan>({
  id: "selection",
  law: {
    statement:
      "For every measurement, as the CLI prints it and the panel reads it, and history of clicks in the Disk panel, the panel shows the server's stops in the server's words (L6), a way its driver withholds greyed and never picked, its owner's \"?\" giving the server's reason (W3), a category's depths are None and its owners' stops in depth order (P1), picking one puts each owner at its deepest stop no deeper that takes something (out with none, an owner without stops left as it was; P2), and the depth that would change nothing is lit, else mixed (P3); the pick follows each click's rule; Clean sends exactly what the server runs, each once (L1), an owner at a stop sends the server's expansion of it (L1), what a whole removal takes is not sent and counts once (L2), only a segment (its own, or its category's whole depth) takes an owner whole and nothing is picked in advance (L3), an owner is at its stop iff its ticked leaves are the stop's (L4), Y is the most each row could free by any of its ways (each at its deepest, each byte once, a withheld way never), whatever is picked, at least (≥) when a tool alone knows (L5), a worktree's segment is its server stops (L7), and the checkboxes are tri-state by those rules (L8)",
    authority:
      "owner decision 2026-12-04 (laws L1–L8; B1–B5, D1, D2: the panel takes depth stops only from the server); owner decision 2026-12-05 (unavailable ways shown greyed with why: W3; category presets: P1–P3, the rule nearest lower stop, else out; X of Y with Y the most by any way: L2, L5); plugin/src/cli.ts (the plugin only asks the CLI, decoding with src/contract); the Disk panel and the CLI share one selection format (src/engine/selection.ts)",
    limits:
      "Models the pick, not the DOM (pnpm e2e covers rendering); the tree's layout (which leaves a row holds) is taken from the panel; sizes are the server's input; drivers generated: repos, appFootprint, docker, xcode, packageManagers, downloads; one owner removal per owner",
  },
  // What the laws judge: the pick, the figures, the stops as read, what
  // whole removals take, the two ways of one item, and which owner stands
  // as one row; the tree's layout and words are tests/plugin-disk-tree.test.ts's.
  owns: [
    "plugin/src/gui/disk/tree/pick.ts",
    "plugin/src/gui/disk/tree/ticks.ts",
    "plugin/src/gui/disk/tree/figures.ts#ofParts",
    "plugin/src/gui/disk/tree/figures.ts#nodeFigure",
    "plugin/src/gui/disk/tree/figures.ts#categoryCould",
    "plugin/src/gui/disk/tree/figures.ts#categoryKnown",
    "plugin/src/gui/disk/tree/figures.ts#chosenOf",
    "plugin/src/gui/disk/tree/figures.ts#bottomBarOf",
    "plugin/src/gui/disk/tree/graph.ts#takenByOf",
    "plugin/src/gui/disk/tree/graph.ts#partnersOf",
    "plugin/src/gui/disk/tree/stopDefs.ts",
    "plugin/src/gui/disk/tree/presets.ts",
    "plugin/src/gui/disk/tree/build.ts#standsAlone",
    "src/engine/selection.ts#resolveSelection",
    "src/engine/stops.ts#StopId",
    "src/engine/stops.ts#Stop",
  ],
  histories: {
    arbitrary: historyArb,
    runs: 150,
    fixedSeeds: [1, 2],
    // Each bug the pilot found, as the measurement and clicks that showed it.
    fixed: FIXED,
  },
  resolve: (history) => ({ owners: specsOf(history.drafts), clicks: history.clicks }),
  model: () => null,
  driver: recording(drive),
  check: (history, observations) => thrownVerdict(observations) ?? check(history, observations),
});
