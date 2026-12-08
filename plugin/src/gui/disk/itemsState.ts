// Every category's items are read once a measurement shows (a database read, nothing measured), so
// the figures are there before anything opens. The read is a Load (load.ts) keyed by the
// measurement: items read for an older measurement never pass for the one shown. While the shown
// measurement's are read, the trees built last stay shown, frozen (nothing can be picked from
// them), and rows keep their place; a failed read says why where the items would be.
import { createEffect, createMemo, on, type Accessor, untrack } from "solid-js";
import type { MeasureItem, MeasureView, StepCategory } from "../../rpc.ts";
import type { Rpc } from "../appsState.ts";
import { failureOf, type Load } from "../load.ts";
import { createLoad } from "../loadState.ts";
import { nowSeconds } from "../words.ts";
import type { ItemKept } from "../../rpc.ts";
import { categoryTree } from "./tree/build.ts";
import type { CategoryTree } from "./tree/types.ts";

// At most this many reads at once: the server part answers four at a time.
const READS_AT_ONCE = 4;

// What only fills the volume: nothing in it is ever cleaned.
const NEVER_CLEANED: ReadonlySet<StepCategory> = new Set(["Unknown", "System"]);

export const cleanableCategories = (view: MeasureView): ReadonlyArray<StepCategory> =>
  view.categories.map((entry) => entry.category).filter((category) => !NEVER_CLEANED.has(category));

const readAll = async (rpc: Rpc, categories: ReadonlyArray<StepCategory>) => {
  const items: Array<MeasureItem> = [];
  for (let at = 0; at < categories.length; at += READS_AT_ONCE) {
    const batch = categories.slice(at, at + READS_AT_ONCE);
    const read = await Promise.all(batch.map((category) => rpc.measureItems({ category })));
    for (const one of read) items.push(...(one?.items ?? []));
  }
  return items;
};

// The measurement a read is for, as it stands after the runs that took some of it.
const keyOf = (view: MeasureView) => `${view.snapshot}:${view.takenAt}:${view.taken ?? 0}`;

interface Read {
  readonly key: string;
  readonly items: ReadonlyArray<MeasureItem>;
}

export const createItems = (rpc: Rpc, view: Accessor<MeasureView | null>) => {
  const key = createMemo(() => {
    const shown = view();
    return shown === null ? null : keyOf(shown);
  });
  const read = createLoad<Read>(async () => {
    const shown = untrack(view);
    if (shown === null) return { key: "", items: [] };
    return { key: keyOf(shown), items: await readAll(rpc, cleanableCategories(shown)) };
  }, "the measurement's items");
  // Read again only for another measurement.
  createEffect(
    on(key, (now) => {
      if (now !== null) void read.refresh();
    }),
  );
  // The items of the measurement shown: Known only once read for it.
  const load = createMemo((): Load<ReadonlyArray<MeasureItem>> => {
    const now = read.load();
    if (key() === null) return { _tag: "Unknown" };
    if (now._tag !== "Known") return now;
    if (now.value.key !== key()) {
      const message = now.failure;
      return message === null
        ? { _tag: "Loading" }
        : { _tag: "Failed", message, refreshing: false };
    }
    return { ...now, value: now.value.items };
  });
  return {
    load,
    // The items as last read, for whatever measurement: for lookups by key.
    known: (): ReadonlyArray<MeasureItem> => read.known()?.items ?? [],
    // The items read are the shown measurement's.
    fresh: () => load()._tag === "Known",
    failure: () => failureOf(load()),
    refresh: () => void read.refresh(),
  };
};

export type Items = ReturnType<typeof createItems>;

// Each category's tree, its kept owners apart; while the shown measurement's items are read, the
// trees built last.
export const createTrees = (
  view: Accessor<MeasureView | null>,
  items: Items,
  keptOf: (item: MeasureItem) => ItemKept | null,
) =>
  createMemo(
    (last: ReadonlyMap<StepCategory, CategoryTree>): ReadonlyMap<StepCategory, CategoryTree> => {
      const shown = view();
      const load = items.load();
      if (shown === null) return new Map();
      if (load._tag !== "Known") return last;
      const options = { now: nowSeconds(), tools: shown.tools ?? [], keptOf };
      return new Map(
        cleanableCategories(shown).map(
          (category) => [category, categoryTree(category, load.value, options)] as const,
        ),
      );
    },
    new Map(),
  );
