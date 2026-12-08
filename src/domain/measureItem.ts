// Items are bounded per category (ITEM_LIMIT, then one row for the rest) and reconciled with the
// category's entries, so a drill-in adds up to the category's total.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { NodeFacts, NodeParent } from "../engine/graph.ts";
import { Stop } from "../engine/stops.ts";
import { NodeId } from "../engine/ids.ts";
import { ItemAction, OwnerAction } from "./ownerAction.ts";
import type { MeasureEntry } from "./measure.ts";
import { AbsolutePath, Bytes, EpochSeconds, MeasureSnapshotId } from "./primitives.ts";
import { StepCategory, stepCategories } from "./step.ts";
import { clampBytes } from "../text/bytes.ts";

// One claim of an engine owner, as its item shows what makes it up.
export const ItemClaim = Schema.Struct({
  path: AbsolutePath,
  facet: Schema.NullOr(Schema.String),
  bytes: Bytes,
  unreadable: Schema.Boolean,
  // The node of its owner's graph it belongs to; null without a graph.
  node: Schema.NullOr(NodeId),
});
export type ItemClaim = typeof ItemClaim.Type;

// One node of an engine owner's graph (engine/graph.ts), as its item shows
// it. A node hanging under a path (`At`) names what holds that path in the
// measurement (`holder`: another driver's owner, and its node); null when
// nothing does, or it hangs under its owner or another of its nodes.
export const ItemNode = Schema.Struct({
  id: NodeId,
  parent: Schema.NullOr(NodeParent),
  label: Schema.String,
  facts: NodeFacts,
  holder: Schema.NullOr(
    Schema.Struct({ driver: Schema.String, key: Schema.String, node: Schema.NullOr(NodeId) }),
  ),
});
export type ItemNode = typeof ItemNode.Type;

// Where a branch is (derived from the graph when read): only here, or here
// and on its remote; `remote` alone for a remote branch with no local one.
export const BranchLocation = Schema.Literals(["local", "remote", "both"]);
export type BranchLocation = typeof BranchLocation.Type;

export const ItemNodeView = Schema.Struct({
  ...ItemNode.fields,
  // Branch nodes only; null for every other kind.
  location: Schema.NullOr(BranchLocation),
  // A node with stops of its own (a worktree: Safe | Remove worktree),
  // derived from its owner's actions when read (engine/stops.ts).
  stops: Schema.optionalKey(Schema.Array(Stop)),
});
export type ItemNodeView = typeof ItemNodeView.Type;

// How many items a category keeps; the rest are one row.
const ITEM_LIMIT = 200;

// The keys of the rows no item of a source has.
const MORE_KEY = "more";
const UNACCOUNTED_KEY = "unaccounted";

export const MeasureItem = Schema.Struct({
  category: StepCategory,
  // Stable within its category from one measurement to the next: a bundle id,
  // an image id, a udid, a section's name, a path.
  key: Schema.String,
  label: Schema.String,
  path: Schema.NullOr(AbsolutePath),
  bytes: Bytes,
  // Of `bytes`, what the steps planned now would free.
  reclaimableBytes: Bytes,
  // Of the rest, what a source the config turns off would free if it were on.
  potentialBytes: Bytes,
  // The repository it belongs to; null for what belongs to no project.
  project: Schema.NullOr(AbsolutePath),
  // A few words that do not go stale: "iOS 17.2 · Shutdown", "never pruned".
  detail: Schema.NullOr(Schema.String),
  // When it was last used or changed, when that is known.
  lastUsed: Schema.NullOr(EpochSeconds),
});
export type MeasureItem = typeof MeasureItem.Type;

// How an owner is kept (engine/kept.ts): its driver's keep list in config.json, a hold, or it is
// (or holds) what runs this cleanup, so every way it has is withheld. Kept, it is never planned for
// removal; the panel shows it locked, with `reason`, in its category's Kept group. `listed`: its
// keep list names it by its own entry, so un-ignoring it (taking that entry out) stops keeping it;
// a glob, a hold or running keeps it otherwise.
export const ItemKept = Schema.Struct({
  by: Schema.Literals(["Config", "Hold", "Running"]),
  reason: Schema.String,
  listed: Schema.Boolean,
});
export type ItemKept = typeof ItemKept.Type;

export const ItemView = Schema.Struct({
  ...MeasureItem.fields,
  // Read when the items are (it may have changed since the measurement): null when not kept, or
  // its driver keeps nothing.
  kept: Schema.NullOr(ItemKept),
  // Its driver has a keep list that can name it: the panel offers Ignore (src/domain/keepList.ts).
  keepable: Schema.Boolean,
  // An engine owner's claims (its facets), the largest first; absent for an
  // item no driver's owner makes up (a System volume, the rest of a category).
  claims: Schema.optionalKey(Schema.Array(ItemClaim)),
  // What its driver offered for it, report-only notices included; absent
  // when it offered nothing or the item is no owner.
  actions: Schema.optionalKey(Schema.Array(ItemAction)),
  // Its graph, parents before children; absent without one.
  nodes: Schema.optionalKey(Schema.Array(ItemNodeView)),
  // Its depth stops, shallow to deep (derived from its actions when read:
  // engine/stops.ts); its nodes carry their own; absent for an item that
  // is no owner.
  stops: Schema.optionalKey(Schema.Array(Stop)),
});
export type ItemView = typeof ItemView.Type;

// What `cleanup measure --items <category> --json` prints: the newest
// measurement's items of one category, the largest first.
export const ItemsView = Schema.Struct({
  snapshot: MeasureSnapshotId,
  takenAt: EpochSeconds,
  category: StepCategory,
  items: Schema.Array(ItemView),
});
export type ItemsView = typeof ItemsView.Type;

// A measurement's items of one category, as the store reads them.
export const StoredItems = Schema.Struct({
  snapshot: MeasureSnapshotId,
  takenAt: EpochSeconds,
  items: Schema.Array(MeasureItem),
  // The claims of the category's engine owners, by item key.
  claims: Schema.Array(Schema.Struct({ owner: Schema.String, ...ItemClaim.fields })),
  // What their drivers offered, by item key.
  actions: Schema.Array(Schema.Struct({ owner: Schema.String, ...OwnerAction.fields })),
  // Their graphs, by item key.
  nodes: Schema.Array(Schema.Struct({ owner: Schema.String, ...ItemNode.fields })),
});
export type StoredItems = typeof StoredItems.Type;

// A measured action a step finished Done after the measurement was taken, as the store reads it
// (domain/settled.ts takes it out of what the measurement shows).
export const DoneRow = Schema.Struct({
  driver: Schema.String,
  key: Schema.String,
  id: Schema.String,
  kind: Schema.String,
  frees: Schema.NullOr(Bytes),
  node: Schema.NullOr(Schema.String),
  whole: Schema.Boolean,
  category: StepCategory,
});
export type DoneRow = typeof DoneRow.Type;

interface ItemInput {
  readonly category: StepCategory;
  readonly key: string;
  readonly label: string;
  readonly bytes: number;
  readonly reclaimableBytes?: number;
  readonly potentialBytes?: number;
  readonly path?: AbsolutePath | null;
  readonly project?: AbsolutePath | null;
  readonly detail?: string | null;
  readonly lastUsed?: EpochSeconds | null;
}

// An item; what it could free, now and with every source on, never exceeds
// what it holds.
export const measureItem = (input: ItemInput): MeasureItem => {
  const bytes = Math.max(0, Math.round(input.bytes));
  const reclaimable = clampBytes(input.reclaimableBytes ?? 0, bytes);
  return {
    category: input.category,
    key: input.key,
    label: input.label,
    path: input.path ?? null,
    bytes: Bytes.make(bytes),
    reclaimableBytes: Bytes.make(reclaimable),
    potentialBytes: Bytes.make(clampBytes(input.potentialBytes ?? 0, bytes - reclaimable)),
    project: input.project ?? null,
    detail: input.detail ?? null,
    lastUsed: input.lastUsed ?? null,
  };
};

interface Sums {
  readonly bytes: number;
  readonly reclaimableBytes: number;
  readonly potentialBytes: number;
}

const sums = (rows: ReadonlyArray<Sums>): Sums => ({
  bytes: rows.reduce((total, row) => total + row.bytes, 0),
  reclaimableBytes: rows.reduce((total, row) => total + row.reclaimableBytes, 0),
  potentialBytes: rows.reduce((total, row) => total + row.potentialBytes, 0),
});

const newer = (a: EpochSeconds | null, b: EpochSeconds | null) =>
  a === null || (b !== null && b > a) ? b : a;

// Two items under one key (an app installed twice) are one row.
const merged = (first: MeasureItem, second: MeasureItem): MeasureItem =>
  measureItem({
    ...first,
    ...sums([first, second]),
    lastUsed: newer(first.lastUsed, second.lastUsed),
  });

const byKey = (items: ReadonlyArray<MeasureItem>) => {
  const rows = new Map<string, MeasureItem>();
  for (const item of items) {
    const known = rows.get(item.key);
    rows.set(item.key, known === undefined ? item : merged(known, item));
  }
  return [...rows.values()];
};

const largestFirst = (a: MeasureItem, b: MeasureItem) =>
  b.bytes - a.bytes || a.label.localeCompare(b.label) || a.key.localeCompare(b.key);

const plural = (count: number) => (count === 1 ? "1 more item" : `${count} more items`);

// The largest items, and the rest as one row.
const bounded = (category: StepCategory, items: ReadonlyArray<MeasureItem>) => {
  const sorted = items.toSorted(largestFirst);
  const rest = sorted.slice(ITEM_LIMIT);
  if (rest.length === 0) return sorted;
  const more = measureItem({ category, key: MORE_KEY, label: plural(rest.length), ...sums(rest) });
  return [...sorted.slice(0, ITEM_LIMIT), more];
};

// What the category's entries hold that no item names, as one row; none when
// the items account for all of it.
const unaccounted = (
  category: StepCategory,
  entries: ReadonlyArray<MeasureEntry>,
  items: ReadonlyArray<MeasureItem>,
): ReadonlyArray<MeasureItem> => {
  const total = sums(entries);
  const named = sums(items);
  const row = measureItem({
    category,
    key: UNACCOUNTED_KEY,
    label: "Not itemised",
    bytes: total.bytes - named.bytes,
    reclaimableBytes: total.reclaimableBytes - named.reclaimableBytes,
    potentialBytes: total.potentialBytes - named.potentialBytes,
    detail: "measured in total only",
  });
  return row.bytes > 0 ? [row] : [];
};

// Every category's items, one row per key, bounded, and reconciled with the
// category's entries.
export const reconcileItems = (
  entries: ReadonlyArray<MeasureEntry>,
  items: ReadonlyArray<MeasureItem>,
): ReadonlyArray<MeasureItem> =>
  stepCategories.flatMap((category) => {
    const mine = byKey(items.filter((item) => item.category === category));
    const theirs = entries.filter((entry) => entry.category === category);
    return bounded(category, mine).concat(unaccounted(category, theirs, mine));
  });
