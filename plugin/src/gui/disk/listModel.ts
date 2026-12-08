// Unclaimed and System are muted and never cleaned; what macOS can purge by itself is a row of its
// own, outside every total.
import type { MeasureView } from "../../rpc.ts";
import { type CategoryRow, NO_SIZE, stableRows } from "./categoryModel.ts";
import { EXPLAINED, LABELS, type SliceKey } from "../diskModel.ts";
import { human } from "../words.ts";
import { actionable, type CategoryTree } from "./tree/types.ts";

export const PURGEABLE = "Purgeable";
export type RowKey = SliceKey | typeof PURGEABLE;

export const PURGEABLE_EXPLAINED =
  "Space macOS counts as used but frees by itself when an app needs room: APFS local " +
  "snapshots (Time Machine), iCloud files it can evict and download again, and system " +
  "caches. Not something this panel cleans, so it is not in what could be freed.";

// The category a row stands for; null for the purgeable one.
export const categoryOf = (key: RowKey): SliceKey | null => (key === PURGEABLE ? null : key);

export interface ListRow {
  readonly key: RowKey;
  readonly label: string;
  readonly size: string;
  readonly bytes: number;
  readonly unavailable: boolean;
  // Unclaimed and System: muted, never cleaned.
  readonly muted: boolean;
  readonly explained: string;
}

const NEVER: ReadonlySet<RowKey> = new Set(["Unknown", "System"]);

const fromCategory = (row: CategoryRow): ListRow => ({
  key: row.key,
  label: LABELS[row.key],
  size: row.size,
  bytes: row.bytes,
  unavailable: row.unavailable,
  muted: NEVER.has(row.key),
  explained: EXPLAINED[row.key],
});

const purgeableRow = (view: MeasureView | null): ListRow => {
  const bytes = view?.volume?.purgeableBytes ?? 0;
  return {
    key: PURGEABLE,
    label: "System cache (purgeable)",
    size: view === null ? NO_SIZE : human(bytes),
    bytes,
    unavailable: false,
    muted: true,
    explained: PURGEABLE_EXPLAINED,
  };
};

// System when the measurement leaves it to the bar: what is used and no
// category holds.
const systemRow = (view: MeasureView): ListRow => {
  const used = (view.volume?.usedBytes ?? 0) - (view.volume?.purgeableBytes ?? 0);
  const held = view.categories.reduce((sum, entry) => sum + entry.bytes, 0);
  const bytes = Math.max(0, used - held);
  return fromCategory({
    key: "System",
    size: human(bytes),
    bytes,
    reclaim: { _tag: "Nothing" },
    unavailable: false,
  });
};

const withSystem = (view: MeasureView | null, rows: ReadonlyArray<ListRow>) =>
  view === null || rows.some((row) => row.key === "System") ? rows : [...rows, systemRow(view)];

// The rows in the bar's order, the purgeable one just before System.
export const listRows = (view: MeasureView | null): ReadonlyArray<ListRow> => {
  const rows = withSystem(
    view,
    stableRows(view).map((row) => fromCategory(row)),
  );
  const system = rows.findIndex((row) => row.key === "System");
  const at = system === -1 ? rows.length : system;
  return [...rows.slice(0, at), purgeableRow(view), ...rows.slice(at)];
};

const UNITS: Partial<Record<SliceKey, string>> = {
  Apps: "app",
  Repos: "repo",
  Docker: "engine",
  Runtimes: "manager",
};

const count = (n: number, unit: string) => `${n} ${n === 1 ? unit : `${unit}s`}`;

// "61.3 GB on disk · 12 apps"; "—" before a measurement.
export const rowSub = (row: ListRow, tree: CategoryTree | undefined, measured: boolean) => {
  if (!measured) return NO_SIZE;
  const owners = tree?.roots.length ?? 0;
  const unit = row.key === PURGEABLE ? undefined : (UNITS[row.key] ?? "item");
  return owners > 0 && unit !== undefined
    ? `${row.size} on disk · ${count(owners, unit)}`
    : `${row.size} on disk`;
};

export type RowRight =
  | { readonly _tag: "Dash" }
  | { readonly _tag: "Purgeable" }
  | { readonly _tag: "Never" }
  | { readonly _tag: "Nothing" }
  | { readonly _tag: "Unavailable" }
  | { readonly _tag: "Tree"; readonly tree: CategoryTree };

// What the right column of a category shows.
export const rowRight = (
  row: ListRow,
  tree: CategoryTree | undefined,
  measured: boolean,
): RowRight => {
  if (!measured) return { _tag: "Dash" };
  if (row.key === PURGEABLE) return { _tag: "Purgeable" };
  if (row.muted) return { _tag: "Never" };
  if (row.unavailable) return { _tag: "Unavailable" };
  if (tree === undefined) return { _tag: "Dash" };
  return actionable(tree) ? { _tag: "Tree", tree } : { _tag: "Nothing" };
};
