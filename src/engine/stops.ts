// Derived whenever read, never stored. The daily run (plan/drivers.ts) runs unasked only due Safe
// chores, all inside the owner's Safe stop; what it asks about sits in deeper stops.
// Laws: tests/oracles/stops.oracle.test.ts (L1, L5, L6, L7, L9)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import type { OwnerAction } from "../domain/ownerAction.ts";
import { Bytes } from "../domain/primitives.ts";
import { safetyClassOf } from "../domain/safety.ts";
import { type ActionProposal, isDue, safetyOf } from "./action.ts";
import { ancestorsOf, type LinkedKind, subsumersOf } from "./graph.ts";
import { modeOf, preselectOf } from "./modes.ts";
import { stopRulesOf } from "./drivers/manifest.ts";
import {
  type Level,
  levelOf,
  removalLabel,
  removesOwner,
  type StopAction,
  type StopRules,
  withheldRemoval,
} from "./stopRules.ts";

export type { StopAction } from "./stopRules.ts";

export const StopId = Schema.Literals(["Safe", "Deeper", "Whole"]);
export type StopId = typeof StopId.Type;

export const Stop = Schema.Struct({
  id: StopId,
  label: Schema.String,
  // Every action the stop takes, by id, a whole removal's parts included
  // (a run drops what a chosen whole removal subsumes: selection.ts).
  actions: Schema.Array(Schema.String),
  // It removes the owner (or the node) whole, by `wholeAction`.
  whole: Schema.Boolean,
  wholeAction: Schema.NullOr(Schema.String),
  // One of its actions loses something for good (domain/safety.ts).
  destructive: Schema.Boolean,
  // What it frees, each byte once; the least it frees when some of its
  // actions free what only their tool knows (pnpm store prune).
  frees: Bytes,
  freesComplete: Schema.Boolean,
  // Why its driver withholds it (engine/withheld.ts): it is shown, takes
  // nothing and cannot be chosen; null for a stop that can.
  blocked: Schema.NullOr(Schema.String),
});
export type Stop = typeof Stop.Type;

export const NodeStops = Schema.Struct({ node: Schema.String, stops: Schema.Array(Stop) });
export type NodeStops = typeof NodeStops.Type;

export const OwnerStops = Schema.Struct({
  stops: Schema.Array(Stop),
  nodes: Schema.Array(NodeStops),
});
export type OwnerStops = typeof OwnerStops.Type;

type Nodes = ReadonlyArray<LinkedKind>;

export const stopActionOf = (proposal: ActionProposal): StopAction => ({
  id: proposal.id,
  kind: proposal.kind,
  mode: modeOf(proposal),
  alternativeOf: proposal.alternativeOf ?? null,
  preselect: preselectOf(proposal),
  safety: safetyOf(proposal),
  reportOnly: proposal.effect._tag === "ReportOnly",
  frees: proposal.frees._tag === "Known" ? proposal.frees.bytes : null,
  node: proposal.node ?? null,
  due: isDue(proposal),
  hint: proposal.effect._tag === "ReportOnly" ? proposal.effect.hint : null,
});

// A measured action, as the stops read it (its safety derived as when it was
// proposed).
export const measuredStopAction = (action: OwnerAction): StopAction => ({
  id: action.id,
  kind: action.kind,
  mode: action.mode,
  alternativeOf: action.alternativeOf,
  preselect: action.preselect,
  safety: safetyClassOf(action),
  reportOnly: action.effect === "ReportOnly",
  frees: action.frees,
  node: action.node,
  due: action.due,
  hint: action.effect === "ReportOnly" ? action.hint : null,
});

// Within one stop, a Deeper action replaces the Default it names.
const withoutReplaced = (chosen: ReadonlyArray<StopAction>) => {
  const replaced = new Set(
    chosen.flatMap((one) => (one.mode === "Deeper" ? [one.alternativeOf] : [])),
  );
  return chosen.filter((one) => !replaced.has(one.id));
};

interface Taken {
  readonly id: StopId;
  readonly label: string;
  readonly chosen: ReadonlyArray<StopAction>;
  readonly whole: StopAction | null;
}

// What a run keeps of chosen actions once whole removals took the rest: an
// action under a node a chosen action removes whole goes (graph.ts), and an
// owner removed whole (`removal`) takes its actions placed at no node too.
export const settledOf = <A extends Pick<StopAction, "id" | "node">>(
  chosen: ReadonlyArray<A>,
  nodes: ReadonlyArray<LinkedKind>,
  removal: A | undefined,
): ReadonlyArray<A> => {
  const subsumers = subsumersOf(chosen, nodes);
  return chosen
    .filter((one) => (subsumers.get(one.id) ?? []).length === 0)
    .filter((one) => removal === undefined || one === removal || one.node !== null);
};

const stopOf = (taken: Taken, nodes: Nodes): Stop => {
  const { chosen } = taken;
  const kept = settledOf(chosen, nodes, taken.whole ?? undefined);
  return {
    id: taken.id,
    label: taken.label,
    actions: chosen.map((one) => one.id),
    whole: taken.whole !== null,
    wholeAction: taken.whole?.id ?? null,
    destructive: chosen.some((one) => one.safety === "Destructive"),
    frees: Bytes.make(kept.reduce((total, one) => total + (one.frees ?? 0), 0)),
    freesComplete: kept.every((one) => one.frees !== null),
    blocked: null,
  };
};

const sameActions = (a: Stop, b: Stop) =>
  a.actions.length === b.actions.length && a.actions.every((id) => b.actions.includes(id));

// Empty stops, and a stop no deeper than the one before it, left out.
const distinct = (stops: ReadonlyArray<Stop>) => {
  const kept: Array<Stop> = [];
  for (const stop of stops) {
    const before = kept.at(-1);
    if (stop.actions.length === 0) continue;
    if (before === undefined || !sameActions(before, stop)) kept.push(stop);
  }
  return kept;
};

interface Leveled {
  readonly action: StopAction;
  readonly level: Level | null;
}

const at = (leveled: ReadonlyArray<Leveled>, levels: ReadonlyArray<Level>) =>
  leveled
    .filter((one) => one.level !== null && levels.includes(one.level))
    .map((one) => one.action);

// The owner's whole removal: the action that removes it (a driver proposes
// one at most), and what goes with it (the other Whole actions).
const wholeStop = (
  rules: StopRules,
  leveled: ReadonlyArray<Leveled>,
  nodes: Nodes,
): Stop | null => {
  const chosen = at(leveled, ["Whole"]);
  const removal = chosen.find((one) => removesOwner(rules, one.kind));
  if (removal === undefined) return null;
  const label = removalLabel(rules, removal.kind);
  return stopOf({ id: "Whole", label, chosen, whole: removal }, nodes);
};

// The owner's whole removal its driver withholds, with every reason it gave;
// null when it withholds none.
const withheldStop = (rules: StopRules, actions: ReadonlyArray<StopAction>): Stop | null => {
  const found = actions.flatMap((one) => {
    const removal = one.reportOnly ? withheldRemoval(rules, one.kind) : null;
    return removal === null ? [] : [{ removal, reason: one.hint ?? "" }];
  });
  const [first] = found;
  if (first === undefined) return null;
  return {
    id: "Whole",
    label: removalLabel(rules, first.removal),
    actions: [],
    whole: true,
    wholeAction: null,
    destructive: false,
    frees: Bytes.make(0),
    freesComplete: true,
    blocked: [...new Set(found.map((one) => one.reason))].join("; "),
  };
};

const ownerStops = (rules: StopRules, leveled: ReadonlyArray<Leveled>, nodes: Nodes) => {
  const safe = withoutReplaced(at(leveled, ["Safe"]));
  const deeper = withoutReplaced(at(leveled, ["Safe", "Deeper"]));
  const whole = wholeStop(rules, leveled, nodes);
  const offered = distinct([
    stopOf({ id: "Safe", label: rules.labels.Safe, chosen: safe, whole: null }, nodes),
    stopOf({ id: "Deeper", label: rules.labels.Deeper, chosen: deeper, whole: null }, nodes),
    ...(whole === null ? [] : [whole]),
  ]);
  const blocked =
    whole === null
      ? withheldStop(
          rules,
          leveled.map((one) => one.action),
        )
      : null;
  return blocked === null ? offered : [...offered, blocked];
};

// A node's own stops: the Safe actions at and below it, and its removal.
const nodeStops = (
  rules: StopRules,
  node: Pick<LinkedKind, "id">,
  leveled: ReadonlyArray<Leveled>,
  nodes: Nodes,
): NodeStops | null => {
  const ancestors = ancestorsOf(nodes);
  const within = (one: StopAction) =>
    one.node !== null &&
    (one.node.id === node.id || (ancestors.get(one.node.id) ?? []).includes(node.id));
  const removal = leveled.find(
    (one) => one.action.node?.id === node.id && one.action.node.whole,
  )?.action;
  if (removal === undefined) return null;
  const safe = at(leveled, ["Safe"]).filter((one) => within(one) && one !== removal);
  const label = removalLabel(rules, removal.kind);
  const stops = distinct([
    stopOf({ id: "Safe", label: "Safe", chosen: withoutReplaced(safe), whole: null }, nodes),
    stopOf({ id: "Whole", label, chosen: [removal], whole: removal }, nodes),
  ]);
  return { node: node.id, stops };
};

// An owner's stops, and those of its nodes that have their own.
export const stopsOf = (
  driver: string,
  actions: ReadonlyArray<StopAction>,
  nodes: Nodes,
): OwnerStops => {
  const rules = stopRulesOf(driver);
  const leveled = actions.map((action) => ({ action, level: levelOf(rules, action, actions) }));
  const kinds = rules.nodeKinds ?? new Set<string>();
  const own = nodes
    .filter((node) => kinds.has(node.facts._tag))
    .flatMap((node) => {
      const found = nodeStops(rules, node, leveled, nodes);
      return found === null ? [] : [found];
    });
  return { stops: ownerStops(rules, leveled, nodes), nodes: own };
};

// One stop of the owner, or of one of its nodes; null when it has no such
// stop.
export const stopNamed = (
  stops: OwnerStops,
  stop: StopId,
  node: string | null = null,
): Stop | null => {
  const list = node === null ? stops.stops : stops.nodes.find((one) => one.node === node)?.stops;
  return list?.find((one) => one.id === stop) ?? null;
};
