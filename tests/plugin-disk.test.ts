// The disk dashboard's model: a measurement as slices in a fixed order, laid
// out on the panel's one bar (never wider than what is used, System and
// Unclaimed muted and last, purgeable and available after it), and partial
// sizes as lower bounds.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { array, assert as check, integer, property } from "fast-check";
import { diskBar } from "../plugin/src/gui/diskBar.ts";
import { selectableOf } from "../plugin/src/gui/disk/categoryModel.ts";
import {
  EXPLAINED,
  LABELS,
  measuredAt,
  SLICE_ORDER,
  sizeOf,
  slices,
  usage,
  volumeWords,
} from "../plugin/src/gui/diskModel.ts";
import type { MeasureView, StepCategory } from "../plugin/src/rpc.ts";
import { volumeOf } from "./support/volume.ts";
import { GB } from "../src/text/bytes.ts";

type Category = MeasureView["categories"][number];

const category = (name: StepCategory, bytes: number, extra: Partial<Category> = {}): Category => ({
  category: name,
  bytes,
  reclaimableBytes: 0,
  potential: null,
  status: "Complete",
  notes: [],
  ...extra,
});

const view = (extra: Partial<MeasureView> = {}): MeasureView => {
  const categories = extra.categories ?? [
    category("Simulators", 0, { status: "Unavailable", notes: ["Xcode is not installed"] }),
    category("Repos", 40 * GB, { reclaimableBytes: 5 * GB }),
    category("Apps", 30 * GB, { reclaimableBytes: 2 * GB }),
    category("Caches", 10 * GB, { reclaimableBytes: 3 * GB, status: "Partial" }),
  ];
  const measuredBytes = categories.reduce((sum, entry) => sum + entry.bytes, 0);
  return {
    snapshot: 1,
    takenAt: 1_000_000,
    durationSeconds: 75,
    expectedSeconds: 75,
    volume: volumeOf(500 * GB, 300 * GB),
    categories,
    projects: [],
    measuredBytes,
    reclaimableBytes: categories.reduce((sum, entry) => sum + entry.reclaimableBytes, 0),
    lastPhases: [],
    conflicts: [],
    skippedDrivers: [],
    skippedPlaces: [],
    machine: { id: "mac", label: "Mac" },
    tools: [],
    ...extra,
  };
};

describe("slices", () => {
  test("follow the fixed order, whatever order the CLI sent; a retired category only with bytes", () => {
    const keys = slices(view()).map((slice) => slice.key);
    // Simulators is no driver's any more: unmeasured, it is no row at all.
    assert.deepEqual(keys, ["Apps", "Repos", "Caches"]);
    const positions = keys.map((key) => SLICE_ORDER.indexOf(key));
    assert.deepEqual(
      positions,
      positions.toSorted((a, b) => a - b),
    );
  });

  test("no slice is computed: what the categories leave is the CLI's System and Unclaimed", () => {
    const shown = slices(view());
    assert.equal(
      shown.reduce((sum, slice) => sum + slice.bytes, 0),
      view().measuredBytes,
    );
    const engine = view({
      categories: [
        category("System", 90 * GB),
        category("Unknown", 20 * GB),
        category("Cloud", GB),
      ],
    });
    assert.deepEqual(
      slices(engine).map((slice) => LABELS[slice.key]),
      ["Cloud folders", "Unclaimed", "System"],
    );
  });

  test("Downloads is an engine category: listed even when empty, after the cloud folders", () => {
    const engine = view({
      categories: [category("System", 90 * GB), category("Downloads", 0), category("Cloud", GB)],
    });
    assert.deepEqual(
      slices(engine).map((slice) => slice.key),
      ["Cloud", "Downloads", "System"],
    );
  });

  test("without the volume there is no usage", () => {
    assert.equal(usage(view({ volume: null })), null);
  });
});

// One category per size, in the fixed order.
const sized = (sizes: ReadonlyArray<number>) =>
  sizes.map((bytes, index) => category(SLICE_ORDER[index] as StepCategory, bytes));

const TB = 1000 * GB;

// The bar's bytes: each segment's width times the volume's capacity.
const bytesOf = (segments: ReturnType<typeof diskBar>, total: number) =>
  segments.map((segment) => segment.fraction * total);

const sum = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);

// The used segments together are what is used (none wider), and the bar is
// never wider than the volume.
const barFits = (sizes: ReadonlyArray<number>, available: number) => {
  const measured = view({ categories: sized(sizes), volume: volumeOf(TB, available) });
  const segments = diskBar(measured);
  const used = TB - available;
  const usedBytes = sum(
    bytesOf(
      segments.filter((segment) => segment.key !== "available"),
      TB,
    ),
  );
  assert.ok(usedBytes <= used + 1);
  if (sizes.some((size) => size > 0)) assert.ok(Math.abs(usedBytes - used) < 1);
  assert.ok(sum(segments.map((segment) => segment.fraction)) <= 1 + 1e-9);
  assert.ok(segments.every((segment) => segment.fraction > 0));
};

describe("the disk bar", () => {
  test("before anything is measured, it is the plain used bar", () => {
    const empty = view({ categories: [], volume: volumeOf(TB, 400 * GB) });
    assert.deepEqual(
      diskBar(empty).map((segment) => [segment.key, segment.kind, segment.fraction]),
      [
        ["used", "used", 0.6],
        ["available", "free", 0.4],
      ],
    );
  });

  test("measured, the used space splits by category, System and Unclaimed muted and last", () => {
    const measured = view({
      categories: [
        category("System", 170 * GB),
        category("Unknown", 50 * GB),
        category("Apps", 100 * GB),
        category("Docker", 0),
        category("Repos", 250 * GB),
      ],
      volume: { ...volumeOf(TB, 400 * GB), purgeableBytes: 30 * GB },
    });
    const segments = diskBar(measured, new Map([["Repos", 50 * GB]]));
    assert.deepEqual(
      segments.map((segment) => segment.key),
      ["Apps", "Repos", "Unknown", "System", "purgeable", "available"],
    );
    assert.deepEqual(
      segments.map((segment) => [segment.kind, segment.category]),
      [
        ["category", "Apps"],
        ["category", "Repos"],
        ["muted", "Unknown"],
        ["muted", "System"],
        ["purgeable", null],
        ["free", null],
      ],
    );
    // What is selected is the segment's hatched share, and said in its title.
    assert.equal(segments[1]?.title, "Repos · 250.0 GB · 50.0 GB selected");
    assert.equal(segments[1]?.chosen, 0.2);
    assert.equal(segments[0]?.chosen, 0);
    // Purgeable is part of what is used; available is all the rest.
    const [purgeable, free] = bytesOf(segments, TB).slice(-2);
    assert.ok(Math.abs((purgeable ?? 0) - 30 * GB) < 1);
    assert.ok(Math.abs((free ?? 0) - 400 * GB) < 1);
  });

  test("the categories never take more than what is used; what they leave is System's", () => {
    check(
      property(
        array(integer({ min: 0, max: 600 * GB }), { maxLength: 8 }),
        integer({ min: 0, max: TB }),
        barFits,
      ),
    );
  });

  test("unavailable categories take no room; an unread volume has no bar", () => {
    assert.ok(diskBar(view()).every((segment) => segment.key !== "Simulators"));
    assert.deepEqual(diskBar(view({ volume: null })), []);
  });
});

describe("sizes", () => {
  test("a partial size is a lower bound; an unavailable one has no number", () => {
    assert.equal(sizeOf(GB, "Complete"), "1.0 GB");
    assert.equal(sizeOf(GB, "Partial"), "at least 1.0 GB");
    assert.equal(sizeOf(GB, "Unavailable"), "unavailable");
  });

  test("a measurement's age reads in minutes, hours, then days", () => {
    assert.equal(measuredAt(1000, 1030), "Measured just now");
    assert.equal(measuredAt(1000, 1000 + 5 * 60), "Measured 5 min ago");
    assert.equal(measuredAt(1000, 1000 + 3 * 3600), "Measured 3 h ago");
    assert.equal(measuredAt(0, 3 * 86_400), "Measured 3 days ago");
  });
});

describe("the folder categories and the rest of the disk", () => {
  const folders = view({
    categories: [
      category("System", 38 * GB),
      category("Packages", 37 * GB, {
        potential: { bytes: 5 * GB, reason: "enable Package stores in Settings" },
      }),
      category("DevTools", 46 * GB),
      category("Apps", 24 * GB),
    ],
    volume: {
      totalBytes: 494 * GB,
      freeBytes: 62 * GB,
      availableBytes: 62 * GB,
      usedBytes: 432 * GB,
      purgeableBytes: 9 * GB,
    },
  });

  test("each has a name and a place in the bar; System is the last", () => {
    const shown = slices(folders);
    assert.deepEqual(
      shown.map((slice) => LABELS[slice.key]),
      ["Apps", "Developer tools & Xcode", "Package managers", "System"],
    );
  });

  test("the header says used, available and purgeable as Finder does", () => {
    const volume = usage(folders);
    assert.ok(volume !== null);
    const words = volumeWords(volume);
    assert.equal(
      `${words.used}${words.rest}`,
      "432.0 GB used of 494.0 GB · 62.0 GB available (+ 9.0 GB the system can purge)",
    );
    const none = usage(view());
    assert.ok(none !== null && !volumeWords(none).rest.includes("can purge"));
  });

  test("what is measured only has no checkbox; the others may be chosen for a cleanup", () => {
    assert.equal(selectableOf("System"), null);
    assert.equal(selectableOf("Archives"), null);
    assert.equal(selectableOf("Unknown"), null);
    assert.equal(selectableOf("Caches"), null);
    assert.equal(selectableOf("Cloud"), "Cloud");
    assert.equal(selectableOf("Runtimes"), "Runtimes");
    assert.ok(SLICE_ORDER.every((key) => EXPLAINED[key].length > 0));
  });
});
