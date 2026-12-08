// An owner's depth stops and what a chosen stop runs (law L6, L9; the
// engine's side of L1 and L5): on generated measured owners, the stops follow
// the drivers' level table, Safe ⊆ Deeper, a Deeper action replaces its
// Default, a stop's frees is what a run of it keeps, each byte once, a
// worktree's own stops are its Safe actions and its removal, a chosen stop
// expands to what a run keeps of it, and a selection naming anything unknown
// is refused whole.
import { constantFrom, nat, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { type Draft, draftsArb, specsOf, type SpecOwner } from "../support/oracle/owners.ts";
import { chooseablesOf } from "../support/oracle/stored.ts";
import { freesOf, settle } from "../support/oracle/settle.ts";
import {
  labelOf,
  levelOf,
  type ModelStop,
  ownerStopsOf,
  worktreeStopsOf,
} from "../support/oracle/stopModel.ts";

// Production, loaded inside the history: a module that cannot load throws
// on every history.
const production = async () => {
  const [selection, stops, rules, manifest] = await Promise.all([
    import("../../src/engine/selection.ts"),
    import("../../src/engine/stops.ts"),
    import("../../src/engine/stopRules.ts"),
    import("../../src/engine/drivers/manifest.ts"),
  ]);
  return {
    resolveSelection: selection.resolveSelection,
    stopsOf: stops.stopsOf,
    levelOf: rules.levelOf,
    stopRulesOf: manifest.stopRulesOf,
  };
};

interface History {
  readonly drafts: ReadonlyArray<Draft>;
  // Something unknown a selection names besides a valid stop.
  readonly unknown: { readonly kind: "owner" | "action" | "stop" | "node"; readonly at: number };
}

const historyArb = record({
  drafts: draftsArb,
  unknown: record({
    kind: constantFrom("owner" as const, "action" as const, "stop" as const, "node" as const),
    at: nat(5),
  }),
});

const sorted = (ids: Iterable<string>) => [...ids].toSorted();

const shape = (
  stops: ReadonlyArray<{
    id: string;
    actions: ReadonlyArray<string>;
    whole: boolean;
    wholeAction: string | null;
    destructive: boolean;
    frees: number;
    freesComplete: boolean;
    blocked: string | null;
  }>,
) =>
  stops.map((stop) => ({
    id: stop.id,
    actions: sorted(stop.actions),
    whole: stop.whole,
    wholeAction: stop.wholeAction,
    destructive: stop.destructive,
    frees: stop.frees,
    freesComplete: stop.freesComplete,
    blocked: stop.blocked,
  }));

const modelShape = (stops: ReadonlyArray<ModelStop>) =>
  stops.map((stop) => ({
    id: stop.id,
    actions: sorted(stop.actions),
    whole: stop.wholeAction !== null || stop.blocked !== null,
    wholeAction: stop.wholeAction,
    destructive: stop.destructive,
    frees: stop.frees,
    freesComplete: stop.complete,
    blocked: stop.blocked,
  }));

const chooseable = (owner: SpecOwner) => chooseablesOf([owner])[0];

const drive = async (
  owners: ReadonlyArray<SpecOwner>,
  unknown: History["unknown"],
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const { resolveSelection, stopsOf, levelOf: levelIn, stopRulesOf } = await production();
  const all = chooseablesOf(owners);
  for (const owner of owners) {
    const one = chooseable(owner);
    if (one === undefined) continue;
    const stops = stopsOf(owner.driver, one.actions, one.nodes);
    const expanded = stops.stops.map((stop) => {
      const found = resolveSelection([{ owner: owner.key, stop: stop.id }], all);
      return [stop.id, found._tag === "Actions" ? sorted(found.ids) : found.reason];
    });
    const nodes = stops.nodes.map((node) => ({
      node: node.node,
      stops: shape(node.stops),
      labels: node.stops.map((stop) => stop.label),
      expanded: node.stops.map((stop) => {
        const found = resolveSelection([{ owner: owner.key, node: node.node, stop: stop.id }], all);
        return [stop.id, found._tag === "Actions" ? sorted(found.ids) : found.reason];
      }),
    }));
    const everything = resolveSelection(
      one.actions.filter((action) => !action.reportOnly).map((action) => action.id),
      all,
    );
    const rules = stopRulesOf(owner.driver);
    observe("owner", {
      key: owner.key,
      levels: one.actions.map((action) => [action.id, levelIn(rules, action, one.actions)]),
      everything: everything._tag === "Actions" ? sorted(everything.ids) : everything.reason,
      stops: shape(stops.stops),
      labels: stops.stops.map((stop) => stop.label),
      expanded,
      nodes,
    });
  }
  const first = owners[0];
  const stop =
    first === undefined
      ? []
      : stopsOf(first.driver, chooseable(first)?.actions ?? [], chooseable(first)?.nodes ?? [])
          .stops;
  const open = stop.find((one) => one.blocked === null);
  const valid =
    first === undefined || open === undefined ? [] : [{ owner: first.key, stop: open.id }];
  const named = unknownItem(owners, unknown);
  const refused = resolveSelection([...valid, named], all);
  observe("refused", {
    named,
    tag: refused._tag,
    reason: refused._tag === "Refused" ? refused.reason : "",
  });
};

const STOP_IDS = ["Safe", "Deeper", "Whole"] as const;

const unknownItem = (owners: ReadonlyArray<SpecOwner>, unknown: History["unknown"]) => {
  const spec = owners[unknown.at % owners.length];
  const owner = spec?.key ?? "none";
  if (unknown.kind === "owner") return { owner: `${owner}-gone`, stop: "Safe" as const };
  if (unknown.kind === "action") return { action: `${owner}#gone` };
  if (unknown.kind === "node") return { owner, node: "node-gone", stop: "Safe" as const };
  // A stop the owner does not have, else one of a node that has none.
  const has = new Set(spec === undefined ? [] : ownerStopsOf(spec).map((stop) => stop.id));
  const lacking = STOP_IDS.find((id) => !has.has(id));
  return lacking === undefined
    ? { owner, node: "repo", stop: "Whole" as const }
    : { owner, stop: lacking };
};

const REFUSED_WITH_WHY = "refused, naming why";

// The engine's side: what a chosen stop runs is what a run keeps of it; a
// blocked one is refused, saying why.
const expandsToWhatRuns = (
  owner: SpecOwner,
  stops: ReadonlyArray<ModelStop>,
  expanded: ReadonlyArray<readonly [string, unknown]>,
  where: string,
) =>
  differs(
    "owner",
    "L1 a chosen stop expands to what a run keeps of it; W2 a blocked one is refused, naming why",
    expanded.map(([id, found], at) => {
      const blocked = stops[at]?.blocked ?? null;
      const refused = blocked !== null && typeof found === "string" && found.includes(blocked);
      return [id, refused ? REFUSED_WITH_WHY : found];
    }),
    stops.map((stop) => [
      stop.id,
      stop.blocked === null ? sorted(settle(owner, new Set(stop.actions))) : REFUSED_WITH_WHY,
    ]),
    where,
  );

interface Seen {
  readonly key: string;
  readonly levels: ReadonlyArray<readonly [string, unknown]>;
  readonly everything: unknown;
  readonly stops: ReturnType<typeof shape>;
  readonly labels: ReadonlyArray<string>;
  readonly expanded: ReadonlyArray<readonly [string, unknown]>;
  readonly nodes: ReadonlyArray<{
    node: string;
    stops: ReturnType<typeof shape>;
    labels: ReadonlyArray<string>;
    expanded: ReadonlyArray<readonly [string, unknown]>;
  }>;
}

const judgeOwner = (owner: SpecOwner, seen: Seen): Verdict | undefined => {
  const model = ownerStopsOf(owner);
  const kept = model.map((stop) => freesOf(owner, settle(owner, new Set(stop.actions))));
  const worktrees = worktreeStopsOf(owner);
  const every = new Set(owner.actions.filter((one) => !one.reportOnly).map((one) => one.id));
  const kindOf = (id: string | null) => owner.actions.find((one) => one.id === id)?.kind ?? null;
  const notDue = new Set(owner.actions.filter((one) => !one.due).map((one) => one.id));
  return (
    differs(
      "owner",
      "S1 Safe takes only what its driver made due: an active repository's builds are never in it",
      seen.stops
        .filter((stop) => stop.id === "Safe")
        .flatMap((stop) => stop.actions.filter((id) => notDue.has(id))),
      [],
      owner.key,
    ) ??
    differs(
      "owner",
      "L6 each action's level is its driver's table's: Safe, Deeper, Whole, or none (in no stop)",
      seen.levels,
      owner.actions.map((action) => [action.id, levelOf(owner, action)]),
      owner.key,
    ) ??
    differs(
      "owner",
      "L6 each stop is called as its driver calls it (Delete app, Remove repo, Delete VM, …)",
      seen.labels,
      model.map((stop) => labelOf(owner, stop, kindOf(stop.wholeAction))),
      owner.key,
    ) ??
    differs(
      "owner",
      "L6 a worktree's stops are called Safe and Remove worktree",
      seen.nodes.map((one) => [one.node, one.labels]),
      worktrees.map((one) => [
        one.node,
        one.stops.map((stop) => labelOf(owner, stop, kindOf(stop.wholeAction))),
      ]),
      owner.key,
    ) ??
    differs(
      "owner",
      "L1 every action chosen at once runs what nothing chosen with it takes (the owner's removal takes what sits at no node)",
      seen.everything,
      sorted(settle(owner, every)),
      owner.key,
    ) ??
    differs(
      "owner",
      "L6 an owner's stops follow its driver's level table; W1 a removal its driver withholds is its last stop all the same, blocked with every reason given, taking nothing",
      seen.stops,
      modelShape(model),
      owner.key,
    ) ??
    differs(
      "owner",
      "L6 one to three stops, Safe first, a whole removal last",
      seen.stops.length <= 3 &&
        model.every((stop, at) => stop.wholeAction === null || at === model.length - 1),
      true,
      owner.key,
    ) ??
    differs(
      "owner",
      "L5 a stop frees what a run of it keeps, each byte once",
      seen.stops.map((stop) => [stop.frees, stop.freesComplete]),
      kept.map((one) => [one.bytes, one.known]),
      owner.key,
    ) ??
    expandsToWhatRuns(owner, model, seen.expanded, owner.key) ??
    differs(
      "owner",
      "L7 a worktree's stops are its Safe actions at and below it, and its removal",
      seen.nodes.map((one) => [one.node, one.stops]),
      worktrees.map((one) => [one.node, modelShape(one.stops)]),
      owner.key,
    ) ??
    seen.nodes
      .map((one) =>
        expandsToWhatRuns(
          owner,
          worktrees.find((found) => found.node === one.node)?.stops ?? [],
          one.expanded,
          `${owner.key} ${one.node}`,
        ),
      )
      .find((verdict) => verdict !== undefined)
  );
};

const judgeRefused = (value: unknown): Verdict | undefined => {
  const { tag, reason, named } = value as {
    tag: string;
    reason: string;
    named: Record<string, string>;
  };
  const what = named["action"] ?? named["node"] ?? named["owner"] ?? "";
  return (
    differs(
      "refused",
      "L9 a refusal names what is unknown",
      what !== "" && typeof reason === "string" && reason.includes(what),
      true,
    ) ??
    differs("refused", "L9 a selection naming anything unknown is refused whole", tag, "Refused")
  );
};

const judgeSeen = (owners: ReadonlyArray<SpecOwner>, value: unknown): Verdict | undefined => {
  const seen = value as Seen;
  const owner = owners.find((one) => one.key === seen.key);
  return owner === undefined ? undefined : judgeOwner(owner, seen);
};

const check = (
  owners: ReadonlyArray<SpecOwner>,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  for (const { checkpoint, value } of observations) {
    const verdict = checkpoint === "owner" ? judgeSeen(owners, value) : judgeRefused(value);
    if (verdict !== undefined) return verdict;
  }
  return pass;
};

type Plan = { owners: ReadonlyArray<SpecOwner>; unknown: History["unknown"] };

oracleProperty<History, null, Plan>({
  id: "stops",
  law: {
    statement:
      "For every measured owner, each action's level is its driver's table's, a removal its driver withholds is its last stop all the same, blocked with every reason the driver gave, taking nothing (W1), and choosing it is refused, naming why (W2), each stop (a worktree's too) is called as its driver calls it, its stops follow its driver's level table (Safe ⊆ Deeper, a Deeper action replacing its Default, a whole removal last with what goes with it, empty and repeated stops left out: L6), each frees what a run of it keeps, each byte once, at least when a tool alone knows some (L5), a worktree's stops are its Safe actions at and below it and its removal (L7), a chosen stop expands to what a run keeps of it (L1), and a selection naming any unknown owner, node, stop or action is refused whole (L9); a Safe stop takes only what its driver made due, so a category's Safe depth, which puts each owner at its Safe stop (P2), never takes an active repository's builds (S1)",
    authority:
      'owner decision 2026-12-04 (laws L1, L5, L6, L7, L9); owner decision 2026-12-05 (unavailable ways are shown, greyed, with why: W1, W2); owner report 2026-12-05 (run 1 step 9 removed mac-cleanup/plugin/dist, an active repository\'s build, through Safe: "Safe was supposed to remove builds only in old repos, not ones in use": S1); src/engine/stopRules.ts level table; src/engine/stops.ts (depth stops derived, never stored)',
    limits:
      "Generated drivers: repos, appFootprint, docker, xcode, packageManagers, downloads (allStops/unusedStops cover the generic rule); one owner removal per owner (a driver proposes one at most)",
  },
  // What the laws judge: the stops of measured actions, their levels, and
  // what a selection expands to; a survey's proposals become stop actions in
  // tests/engine-stops.test.ts.
  owns: [
    "src/engine/stops.ts#stopsOf",
    "src/engine/stops.ts#StopId",
    "src/engine/stops.ts#Stop",
    "src/engine/stops.ts#stopNamed",
    "src/engine/stops.ts#settledOf",
    "src/engine/stopRules.ts",
    "src/engine/selection.ts#resolveSelection",
    "src/engine/graph.ts#subsumersOf",
  ],
  histories: { arbitrary: historyArb, runs: 300, fixedSeeds: [1, 2] },
  resolve: (history) => ({ owners: specsOf(history.drafts), unknown: history.unknown }),
  model: () => null,
  driver: recording(async (plan: Plan, observe) => drive(plan.owners, plan.unknown, observe)),
  check: (plan, observations) => thrownVerdict(observations) ?? check(plan.owners, observations),
});
