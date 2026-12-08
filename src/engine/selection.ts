// Both ways of one item picked by hand stay, and the run asks which (domain/ask.ts Choice).
// Laws: tests/oracles/stops.oracle.test.ts (L1, L9), tests/oracles/selection.oracle.test.ts (L1, L2)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import type { OwnerNode } from "./graph.ts";
import { stopRulesOf } from "./drivers/manifest.ts";
import { removesOwner } from "./stopRules.ts";
import { settledOf, type StopAction, StopId, stopNamed, stopsOf } from "./stops.ts";

export const SelectItem = Schema.Union([
  Schema.Struct({ owner: Schema.String, stop: StopId }),
  Schema.Struct({ owner: Schema.String, node: Schema.String, stop: StopId }),
  Schema.Struct({ action: Schema.String }),
]);
export type SelectItem = typeof SelectItem.Type;

// An action id alone is the same as { action }.
export const Selection = Schema.Array(Schema.Union([Schema.String, SelectItem]));
export type Selection = typeof Selection.Type;

// An owner of the measurement, by item key (`<driver>/<key>`), with every
// action its driver offered and its graph.
export interface Chooseable {
  readonly key: string;
  readonly driver: string;
  readonly actions: ReadonlyArray<StopAction>;
  readonly nodes: ReadonlyArray<Pick<OwnerNode, "id" | "parent" | "facts">>;
}

export type Resolved =
  | { readonly _tag: "Actions"; readonly ids: ReadonlyArray<string> }
  | { readonly _tag: "Refused"; readonly reason: string };

const asItem = (item: Selection[number]): SelectItem =>
  typeof item === "string" ? { action: item } : item;

// The owners a selection names by key, and the actions it names by id.
export const named = (selection: Selection) => {
  const items = selection.map((item) => asItem(item));
  return {
    owners: items.flatMap((item) => ("owner" in item ? [item.owner] : [])),
    actions: items.flatMap((item) => ("action" in item ? [item.action] : [])),
  };
};

const expand = (
  item: SelectItem,
  owners: ReadonlyArray<Chooseable>,
): ReadonlyArray<string> | string => {
  if ("action" in item) {
    const known = owners.some((owner) => owner.actions.some((one) => one.id === item.action));
    return known ? [item.action] : `it has no action ${item.action}`;
  }
  const owner = owners.find((one) => one.key === item.owner);
  if (owner === undefined) return `it has no owner ${item.owner}`;
  const node = "node" in item ? item.node : null;
  const stop = stopNamed(stopsOf(owner.driver, owner.actions, owner.nodes), item.stop, node);
  const where = node === null ? item.owner : `${item.owner} ${node}`;
  if (stop === null) return `${where} has no ${item.stop} stop`;
  return stop.blocked === null
    ? stop.actions
    : `${where}: ${stop.label} is withheld: ${stop.blocked}`;
};

// What one owner's chosen actions keep once whole removals took the rest.
const settled = (owner: Chooseable, chosen: ReadonlySet<string>): ReadonlyArray<string> => {
  const mine = owner.actions.filter((one) => chosen.has(one.id));
  const rules = stopRulesOf(owner.driver);
  const removal = mine.find((one) => removesOwner(rules, one.kind));
  return settledOf(mine, owner.nodes, removal).map((one) => one.id);
};

export const resolveSelection = (
  selection: Selection,
  owners: ReadonlyArray<Chooseable>,
): Resolved => {
  const chosen = new Set<string>();
  for (const item of selection.map((one) => asItem(one))) {
    const found = expand(item, owners);
    if (typeof found === "string") return { _tag: "Refused", reason: found };
    for (const id of found) chosen.add(id);
  }
  const kept = new Set(owners.flatMap((owner) => settled(owner, chosen)));
  // In the order chosen.
  return { _tag: "Actions", ids: [...chosen].filter((id) => kept.has(id)) };
};
