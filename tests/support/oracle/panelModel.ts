// The selection oracle's model of the Disk panel's pick: what each click does
// to what is ticked, written from the owner's decisions of 2026-12-04 and the
// approved laws L1–L9, and of 2026-12-05 (a way withheld is shown, never
// picked; a category's depth for all its owners; Y the most a row frees),
// independent of plugin/src/gui/disk/tree. Its owners
// carry the stops the server sent (an input), its sizes and what a run keeps
// come from settle.ts.
import type { SpecOwner } from "./owners.ts";
import { freesOf, partnersOf, runnable, settle, takersOf } from "./settle.ts";

export interface ServerStop {
  readonly id: string;
  readonly actions: ReadonlyArray<string>;
  readonly whole: boolean;
  readonly frees: number;
  readonly complete: boolean;
  // Why its driver withholds it; null for a stop that can be picked.
  readonly blocked: string | null;
}

export interface ModelOwner {
  readonly spec: SpecOwner;
  readonly stops: ReadonlyArray<ServerStop>;
  // The owner is one row: its one action is every stop it has.
  readonly standalone: boolean;
  // Its own row's layout, as a group.
  readonly row: GroupRow;
  // Its stops' words, as the server sent them: label, and whether it loses
  // something for good.
  readonly words: ReadonlyArray<readonly [string, boolean]>;
}

const rootRow = (owner: ModelOwner) => owner.row;

// A group's row as the tree shows it (its layout is the tree's): its leaves,
// those shown as whole removals without a row, those that ride with the
// owner's stops, its own whole removal.
export interface GroupRow {
  readonly leaves: ReadonlyArray<string>;
  readonly wholes: ReadonlyArray<string>;
  readonly rides: ReadonlyArray<string>;
  readonly whole: string | null;
  readonly layer: boolean;
}

export type Op =
  | { readonly k: "stop"; readonly owner: string; readonly at: number }
  | { readonly k: "leaf"; readonly owner: string; readonly leaf: string }
  | { readonly k: "group"; readonly owner: string; readonly group: GroupRow }
  | { readonly k: "root"; readonly owner: string }
  | { readonly k: "cat"; readonly owners: ReadonlyArray<string> }
  | {
      readonly k: "wt";
      readonly owner: string;
      readonly group: GroupRow;
      readonly stops: ReadonlyArray<ServerStop>;
      readonly at: number;
    }
  | { readonly k: "ignore"; readonly owner: string }
  | { readonly k: "preset"; readonly owners: ReadonlyArray<string>; readonly position: string };

export interface State {
  readonly sel: ReadonlySet<string>;
  readonly stop: ReadonlyMap<string, number>;
  // Owners whose whole removal a segment click chose.
  readonly segmentWhole: ReadonlySet<string>;
}

export const EMPTY: State = { sel: new Set(), stop: new Map(), segmentWhole: new Set() };

export type Tick = "none" | "some" | "all";

export type Mode = "out" | "stop" | "mixed";

export const leavesOf = (owner: ModelOwner) => runnable(owner.spec).map((one) => one.id);

const actionOf = (owner: ModelOwner, id: string) =>
  runnable(owner.spec).find((one) => one.id === id);

export const covered = (owner: ModelOwner, id: string, sel: ReadonlySet<string>) => {
  const action = actionOf(owner, id);
  return action !== undefined && [...takersOf(owner.spec, action)].some((one) => sel.has(one));
};

const minus = (sel: ReadonlySet<string>, ids: Iterable<string>) => {
  const gone = new Set(ids);
  return new Set([...sel].filter((id) => !gone.has(id)));
};

// Ticks these, and unticks the other way of each (a Deeper one whose Default
// is among them stays out).
const add = (owner: ModelOwner, sel: ReadonlySet<string>, ids: ReadonlyArray<string>) => {
  const all = new Set(ids);
  const added = ids.filter((id) => {
    const deeper = actionOf(owner, id)?.alternativeOf !== null;
    return !deeper || ![...partnersOf(owner.spec, id)].some((one) => all.has(one));
  });
  const others = added.flatMap((id) => [...partnersOf(owner.spec, id)]);
  return new Set([...minus(sel, others), ...added]);
};

const firstUsable = (owner: ModelOwner) =>
  owner.stops.findIndex((stop) => !stop.whole && stop.actions.length > 0);

const isIn = (owner: ModelOwner, sel: ReadonlySet<string>) =>
  leavesOf(owner).some((id) => sel.has(id));

// The stop chosen; a whole stop only while its removal is ticked.
export const currentStop = (owner: ModelOwner, state: State) => {
  const chosen = state.stop.get(owner.spec.key);
  if (chosen === undefined) return firstUsable(owner);
  const stop = owner.stops[chosen];
  if (stop?.whole !== true) return chosen;
  const removal = runnable(owner.spec).find(
    (one) => one.whole && stop.actions.includes(one.id) && state.sel.has(one.id),
  );
  return removal === undefined ? firstUsable(owner) : chosen;
};

// What the owner could free: its stop, and what is ticked by hand beyond it.
export const scopeOf = (owner: ModelOwner, state: State): ReadonlySet<string> => {
  const atStop = owner.stops[currentStop(owner, state)]?.actions ?? [];
  const byHand =
    modeOf(owner, state) === "mixed" ? leavesOf(owner).filter((id) => state.sel.has(id)) : [];
  return new Set([...atStop, ...byHand]);
};

const stopActions = (owner: ModelOwner, at: number) => owner.stops[at]?.actions ?? [];

const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((id) => b.includes(id));

export const modeOf = (owner: ModelOwner, state: State): Mode => {
  const picked = leavesOf(owner).filter((id) => state.sel.has(id));
  if (picked.length === 0) return "out";
  return sameSet(picked, stopActions(owner, currentStop(owner, state))) ? "stop" : "mixed";
};

export const putable = (owner: ModelOwner) => owner.standalone || firstUsable(owner) !== -1;

const taken = (owner: ModelOwner, id: string, sel: ReadonlySet<string>) =>
  sel.has(id) || covered(owner, id, sel);

export const groupTick = (owner: ModelOwner, group: GroupRow, sel: ReadonlySet<string>): Tick => {
  if (group.whole !== null && sel.has(group.whole)) return "all";
  const parts = group.leaves.filter((id) => !group.wholes.includes(id));
  if (parts.length > 0 && parts.every((id) => taken(owner, id, sel))) return "all";
  return group.leaves.some((id) => taken(owner, id, sel)) ? "some" : "none";
};

const OWNER_TICK: Record<Mode, Tick> = { out: "none", stop: "all", mixed: "some" };

export const rootTick = (owner: ModelOwner, state: State): Tick => {
  if (owner.standalone) return taken(owner, leavesOf(owner)[0] ?? "", state.sel) ? "all" : "none";
  if (owner.stops.length > 0) return OWNER_TICK[modeOf(owner, state)];
  return groupTick(owner, rootRow(owner), state.sel);
};

export const categoryTick = (owners: ReadonlyArray<ModelOwner>, state: State): Tick => {
  const ticks = owners.filter((one) => putable(one)).map((one) => rootTick(one, state));
  if (ticks.length > 0 && ticks.every((tick) => tick === "all")) return "all";
  return ticks.some((tick) => tick !== "none") ? "some" : "none";
};

// A row a ticked whole removal above takes: every leaf of it but its own
// whole removal is taken by one that is ticked.
export const groupCovered = (owner: ModelOwner, group: GroupRow, sel: ReadonlySet<string>) => {
  const leaves = group.leaves.filter((id) => id !== group.whole);
  return leaves.length > 0 && leaves.every((id) => covered(owner, id, sel));
};

// ---- what each click does -----------------------------------------------------------

const withStop = (owner: ModelOwner, state: State, at: number): State => ({
  sel: new Set([...minus(state.sel, leavesOf(owner)), ...stopActions(owner, at)]),
  stop: new Map([...state.stop, [owner.spec.key, at]]),
  segmentWhole: state.segmentWhole,
});

const withSel = (state: State, sel: ReadonlySet<string>): State => ({ ...state, sel });

const clickLeaf = (owner: ModelOwner, state: State, id: string): State =>
  withSel(state, state.sel.has(id) ? minus(state.sel, [id]) : add(owner, state.sel, [id]));

const clickGroup = (owner: ModelOwner, state: State, group: GroupRow): State => {
  if (groupTick(owner, group, state.sel) === "all")
    return withSel(state, minus(state.sel, group.leaves));
  const parts = group.leaves.filter(
    (id) => !group.wholes.includes(id) && !group.rides.includes(id),
  );
  if (parts.length > 0) return withSel(state, add(owner, state.sel, parts));
  if (group.whole === null || !group.layer) return state;
  return withSel(state, add(owner, state.sel, [group.whole]));
};

const clickRoot = (owner: ModelOwner, state: State): State => {
  if (owner.standalone) return clickLeaf(owner, state, leavesOf(owner)[0] ?? "");
  if (owner.stops.length === 0) {
    return isIn(owner, state.sel) ? withSel(state, minus(state.sel, leavesOf(owner))) : state;
  }
  const mode = modeOf(owner, state);
  const at = currentStop(owner, state);
  const atStop = stopActions(owner, at);
  if (mode === "stop" || (mode === "mixed" && atStop.length === 0)) {
    return withSel(state, minus(state.sel, leavesOf(owner)));
  }
  return atStop.length === 0 ? state : withStop(owner, state, at);
};

const rootIn = (owner: ModelOwner, state: State): State => {
  if (!putable(owner)) return state;
  if (owner.standalone) return withSel(state, add(owner, state.sel, leavesOf(owner)));
  return withStop(owner, state, currentStop(owner, state));
};

const clickCategory = (owners: ReadonlyArray<ModelOwner>, state: State): State => {
  if (categoryTick(owners, state) === "all") {
    return withSel(
      state,
      minus(
        state.sel,
        owners.flatMap((one) => leavesOf(one)),
      ),
    );
  }
  return owners.reduce((next, owner) => rootIn(owner, next), state);
};

const clickWorktree = (owner: ModelOwner, state: State, op: Extract<Op, { k: "wt" }>): State => {
  const stop = op.stops[op.at];
  if (stop === undefined) return state;
  if (stop.whole) return withSel(state, add(owner, state.sel, stop.actions));
  return withSel(state, add(owner, minus(state.sel, op.group.leaves), stop.actions));
};

const clickStop = (owner: ModelOwner, state: State, at: number): State => {
  const next = withStop(owner, state, at);
  if (owner.stops[at]?.whole !== true) return next;
  return { ...next, segmentWhole: new Set([...state.segmentWhole, owner.spec.key]) };
};

const clickOwner = (
  owner: ModelOwner,
  state: State,
  op: Exclude<Op, { k: "cat" } | { k: "preset" }>,
): State => {
  if (op.k === "stop") return clickStop(owner, state, op.at);
  if (op.k === "leaf") return clickLeaf(owner, state, op.leaf);
  if (op.k === "group") return clickGroup(owner, state, op.group);
  if (op.k === "root") return clickRoot(owner, state);
  if (op.k === "wt") return clickWorktree(owner, state, op);
  return withSel(state, minus(state.sel, leavesOf(owner)));
};

// ---- a category's depth (owner decision 2026-12-05) ------------------------------

export const DEPTHS = ["Safe", "Deeper", "Whole"] as const;

const depthOf = (id: string) => DEPTHS.indexOf(id as (typeof DEPTHS)[number]);

// The depths an owner can be put at: the server's stops that take something.
const depthsOf = (owner: ModelOwner): ReadonlyArray<string> =>
  owner.stops.filter((stop) => stop.actions.length > 0).map((stop) => stop.id);

// What a depth is called on the category's row: as every owner with rows
// calls it, else plainly.
const PLAIN: Readonly<Record<string, string>> = { Safe: "Safe", Deeper: "Deeper", Whole: "Remove" };

const presetLabel = (owners: ReadonlyArray<ModelOwner>, id: string) => {
  const labels = new Set(
    owners
      .filter((one) => !one.standalone)
      .flatMap((one) =>
        one.stops.flatMap((stop, at) =>
          stop.id === id && stop.actions.length > 0 ? [one.words[at]?.[0] ?? ""] : [],
        ),
      ),
  );
  return labels.size === 1 ? [...labels][0] : PLAIN[id];
};

// P1 "None", then each depth one of its owners has, deepest last.
export const presetsOf = (owners: ReadonlyArray<ModelOwner>) => {
  const had = new Set(owners.flatMap((one) => depthsOf(one)));
  return [
    ["None", "None"] as const,
    ...DEPTHS.filter((id) => had.has(id)).map((id) => [id, presetLabel(owners, id)] as const),
  ];
};

// P2 each owner at its deepest stop no deeper than the depth that takes
// something; with none, out; one the server gave no stops, as it was. At
// Whole an owner's whole removal is picked as its segment picks it.
const presetIn = (owner: ModelOwner, state: State, position: string): State => {
  const leaves = leavesOf(owner);
  if (position === "None") return withSel(state, minus(state.sel, leaves));
  const fits = owner.stops
    .map((stop, at) => ({ stop, at }))
    .filter(({ stop }) => stop.actions.length > 0 && depthOf(stop.id) <= depthOf(position));
  if (owner.standalone) {
    return withSel(
      state,
      fits.length > 0 ? add(owner, state.sel, leaves) : minus(state.sel, leaves),
    );
  }
  if (owner.stops.length === 0) return state;
  const deepest = fits.at(-1);
  return deepest === undefined
    ? withSel(state, minus(state.sel, leaves))
    : clickStop(owner, state, deepest.at);
};

const clickPreset = (owners: ReadonlyArray<ModelOwner>, state: State, position: string) =>
  owners.reduce((next, owner) => presetIn(owner, next, position), state);

const sameSel = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

// P3 the depth that changes nothing; null: mixed.
export const presetLit = (owners: ReadonlyArray<ModelOwner>, state: State) =>
  presetsOf(owners).find(([id]) => sameSel(clickPreset(owners, state, id).sel, state.sel))?.[0] ??
  null;

export const step = (owners: ReadonlyMap<string, ModelOwner>, state: State, op: Op): State => {
  if (op.k === "preset") {
    return clickPreset(
      op.owners.flatMap((key) => owners.get(key) ?? []),
      state,
      op.position,
    );
  }
  if (op.k === "cat") {
    return clickCategory(
      op.owners.flatMap((key) => owners.get(key) ?? []),
      state,
    );
  }
  const owner = owners.get(op.owner);
  return owner === undefined ? state : clickOwner(owner, state, op);
};

// Whether the click can be made: what a ticked whole removal takes cannot,
// nor an owner's checkbox that could put nothing in, nor a way its driver
// withholds.
export const enabled = (owners: ReadonlyMap<string, ModelOwner>, state: State, op: Op) => {
  if (op.k === "cat" || op.k === "preset" || op.k === "ignore") return true;
  const owner = owners.get(op.owner);
  if (owner === undefined) return false;
  if (op.k === "stop") return owner.stops[op.at]?.blocked === null;
  if (op.k === "leaf") return !covered(owner, op.leaf, state.sel);
  if (op.k === "root") return !(rootTick(owner, state) === "none" && !putable(owner));
  return !groupCovered(owner, op.group, state.sel);
};

// ---- figures ----------------------------------------------------------------------

export const sentOf = (owners: ReadonlyArray<ModelOwner>, state: State) =>
  owners.flatMap((owner) => [
    ...settle(owner.spec, new Set(leavesOf(owner).filter((id) => state.sel.has(id)))),
  ]);

// L5 the most a row frees by any of its ways: each of them at its deepest
// (an item's Deeper way over its Default), each byte once; a way withheld is
// none of them. The pick does not change it.
export const mostOf = (owner: ModelOwner, row: ReadonlyArray<string>) => {
  const ids = new Set(row);
  const deepest = runnable(owner.spec).filter(
    (one) =>
      ids.has(one.id) &&
      !runnable(owner.spec).some((other) => ids.has(other.id) && other.alternativeOf === one.id),
  );
  return freesOf(owner.spec, new Set(deepest.map((one) => one.id)));
};

export const couldOf = (owner: ModelOwner) => mostOf(owner, leavesOf(owner));
