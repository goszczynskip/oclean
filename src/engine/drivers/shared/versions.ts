import type { AbsolutePath } from "../../../domain/primitives.ts";

export interface Versioned {
  // What versions compete within: a plugin, a browser, a product.
  readonly group: string;
  readonly version: string;
  readonly path: AbsolutePath;
}

const parts = (version: string) =>
  version
    .replace(/^v/i, "")
    .split(/[^0-9A-Za-z]+/)
    .filter((part) => part !== "");

const comparePart = (a: string, b: string) => {
  const numeric = /^\d+$/;
  if (numeric.test(a) && numeric.test(b)) return Number(a) - Number(b);
  // A number is newer than a word (1.0.0 > 1.0.0-beta).
  if (numeric.test(a) !== numeric.test(b)) return numeric.test(a) ? 1 : -1;
  return a.localeCompare(b);
};

// One version ran out of parts: a further number is newer (1.0.0.1 > 1.0.0),
// a further word a pre-release, older (1.0.0-beta < 1.0.0).
const endOrder = (one: string | undefined, other: string | undefined) => {
  const extra = one ?? other ?? "";
  const longerIsNewer = /^\d+$/.test(extra) ? 1 : -1;
  return one === undefined ? -longerIsNewer : longerIsNewer;
};

// Negative when `a` is older than `b`: numbers by value, part by part.
export const compareVersions = (a: string, b: string): number => {
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const one = left[index];
    const other = right[index];
    if (one === undefined || other === undefined) return endOrder(one, other);
    const order = comparePart(one, other);
    if (order !== 0) return order;
  }
  return 0;
};

// The versions to let go: all but the `keep` newest of each group, never one
// whose path is in use.
export const oldVersions = (
  all: ReadonlyArray<Versioned>,
  keep: number,
  inUse: ReadonlySet<string> = new Set(),
): ReadonlyArray<Versioned> =>
  [...Map.groupBy(all, (one) => one.group).values()].flatMap((group) =>
    group
      .toSorted((a, b) => compareVersions(b.version, a.version))
      .slice(keep)
      .filter((one) => !inUse.has(one.path)),
  );
