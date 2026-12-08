// The Disk panel's items are read per measurement: while the shown measurement's are read, the
// trees built last stay (the panel freezes them) and the items of the measurement before never
// pass for the new one's; a read that fails says so where the items go, and Try again reads them.
// Driven through createItems and createTrees on Solid's browser build.
import assert from "node:assert/strict";
import { createRoot, createSignal } from "solid-js";
import { describe, test } from "vitest";
import type { Rpc } from "../plugin/src/gui/appsState.ts";
import { createItems, createTrees } from "../plugin/src/gui/disk/itemsState.ts";
import type { MeasureItem, MeasureView } from "../plugin/src/rpc.ts";
import { settle } from "./support/oracle/fakeServer.ts";

const viewOf = (snapshot: number) =>
  ({
    snapshot,
    takenAt: snapshot,
    categories: [{ category: "Apps" }],
    tools: [],
  }) as unknown as MeasureView;

// Reads that wait until the test answers them, in turn.
const pendingReads = () => {
  const waiting: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = [];
  const rpc = {
    measureItems: () =>
      new Promise((resolve, reject) => {
        waiting.push({ resolve, reject });
      }),
  } as unknown as Rpc;
  return { rpc, next: () => waiting.shift() };
};

const keysOf = (items: ReturnType<typeof createItems>) => {
  const load = items.load();
  return load._tag === "Known" ? load.value.map((one) => one.key) : [];
};

const itemsOf = (key: string) => ({ items: [{ key, category: "Apps" } as unknown as MeasureItem] });

const FIRST = () => viewOf(1);

const notKept = () => null;

describe("the items of the measurement shown", () => {
  test("while another measurement's are read: Loading, never the items before; then the new ones", async () => {
    const reads = pendingReads();
    await createRoot(async (dispose: () => void) => {
      const [view, setView] = createSignal<MeasureView | null>(viewOf(1));
      const items = createItems(reads.rpc, view);
      const trees = createTrees(view, items, notKept);
      await settle();
      reads.next()?.resolve(itemsOf("one"));
      await settle();
      assert.equal(items.load()._tag, "Known");
      const first = trees();
      setView(viewOf(2));
      await settle();
      assert.equal(items.load()._tag, "Loading");
      assert.equal(items.fresh(), false);
      assert.equal(trees(), first, "the trees built last stay while the new items are read");
      reads.next()?.resolve(itemsOf("two"));
      await settle();
      assert.deepEqual(keysOf(items), ["two"]);
      dispose();
    });
  });

  test("a read that fails is Failed with why; Try again reads it", async () => {
    const reads = pendingReads();
    await createRoot(async (dispose: () => void) => {
      const items = createItems(reads.rpc, FIRST);
      await settle();
      reads.next()?.reject(new Error("timed out"));
      await settle();
      assert.equal(items.failure(), "timed out");
      items.refresh();
      await settle();
      reads.next()?.resolve(itemsOf("one"));
      await settle();
      assert.equal(items.failure(), null);
      assert.equal(items.fresh(), true);
      dispose();
    });
  });
});
