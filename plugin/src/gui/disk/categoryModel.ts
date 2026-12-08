import type { MeasureView, StepCategory } from "../../rpc.ts";
import { ENGINE_SLICES, SLICE_ORDER, type SliceKey, sizeOf, slices } from "../diskModel.ts";
import { human } from "../words.ts";

export type Reclaim =
  | {
      readonly _tag: "Frees";
      readonly bytes: number;
      readonly text: string;
      // What a run over everything frees now; else what including the
      // category's source (left out of the daily run) would free.
      readonly now: boolean;
      // Measured in part: at least this much.
      readonly partial: boolean;
    }
  // Not measured yet.
  | { readonly _tag: "Unknown" }
  | { readonly _tag: "Unavailable"; readonly text: string }
  | { readonly _tag: "Nothing" };

export interface CategoryRow {
  readonly key: SliceKey;
  readonly size: string;
  readonly bytes: number;
  readonly reclaim: Reclaim;
  readonly unavailable: boolean;
}

const potentials = (view: MeasureView) =>
  new Map(view.categories.map((entry) => [entry.category, entry.potential?.bytes ?? 0] as const));

const reclaimOf = (slice: ReturnType<typeof slices>[number], potential: number): Reclaim => {
  if (slice.status === "Unavailable") {
    return { _tag: "Unavailable", text: slice.notes.join("; ") || "could not be measured" };
  }
  const bytes = slice.reclaimable > 0 ? slice.reclaimable : potential;
  if (bytes <= 0) return { _tag: "Nothing" };
  const amount = slice.status === "Partial" ? "at least " : "~";
  return {
    _tag: "Frees",
    bytes,
    text: `${amount}${human(bytes)}`,
    now: slice.reclaimable > 0,
    partial: slice.status === "Partial",
  };
};

export const categoryRows = (view: MeasureView): ReadonlyArray<CategoryRow> => {
  const byCategory = potentials(view);
  return slices(view).map((slice) => ({
    key: slice.key,
    size: sizeOf(slice.bytes, slice.status),
    bytes: slice.bytes,
    reclaim: reclaimOf(slice, byCategory.get(slice.key) ?? 0),
    unavailable: slice.status === "Unavailable",
  }));
};

// Slices no step acts on: measured or reported only, so never selected for a
// cleanup (Caches: older measurements, which no step cleans any more).
export const MEASURED_ONLY: ReadonlySet<SliceKey> = new Set([
  "System",
  "Archives",
  "Unknown",
  "Caches",
]);

// The category a row's checkbox includes; null for a slice measured only.
export const selectableOf = (key: SliceKey): StepCategory | null =>
  MEASURED_ONLY.has(key) ? null : key;

// What "Clean up…" would free, as the Overview's button says it.
export const cleanUpLabel = (view: MeasureView) =>
  view.reclaimableBytes > 0 ? `Clean up… ~${human(view.reclaimableBytes)}` : "Clean up…";

// What a row shows before it was measured.
export const NO_SIZE = "—";

// Before any measurement: the categories every measurement shows, in its
// order, without sizes; the same rows a measurement fills in.
export const placeholderRows = (): ReadonlyArray<CategoryRow> =>
  SLICE_ORDER.filter((key) => ENGINE_SLICES.has(key)).map((key) => ({
    key,
    size: NO_SIZE,
    bytes: 0,
    reclaim: { _tag: "Unknown" },
    unavailable: false,
  }));

// The rows of the measurement, or the placeholders before one.
export const stableRows = (view: MeasureView | null): ReadonlyArray<CategoryRow> =>
  view === null ? placeholderRows() : categoryRows(view);

// The right column's total: what its rows free together; "at least" when
// one of them was measured in part; null when no row frees anything.
export const columnTotal = (rows: ReadonlyArray<CategoryRow>): string | null => {
  let bytes = 0;
  let partial = false;
  for (const row of rows) {
    if (row.reclaim._tag !== "Frees") continue;
    bytes += row.reclaim.bytes;
    partial ||= row.reclaim.partial;
  }
  if (bytes <= 0) return null;
  return `${partial ? "at least " : "~"}${human(bytes)}`;
};
