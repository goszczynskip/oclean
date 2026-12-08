// Purgeable is part of what is used, as Finder counts it.
import type { MeasureView, StepCategory } from "../rpc.ts";
import { LABELS, type SliceKey, slices } from "./diskModel.ts";
import { human } from "./words.ts";

export type SegmentKind = "category" | "muted" | "used" | "purgeable" | "free";

export interface BarSegment {
  readonly key: string;
  // Of the bar's width, 0 to 1.
  readonly fraction: number;
  // How it is drawn: in its category's colour (muted for what is never
  // cleaned), or as what is used, purgeable (hatched) or available (empty).
  readonly kind: SegmentKind;
  readonly category: StepCategory | null;
  // The tooltip: "Apps · 120.4 GB".
  readonly title: string;
  // The share of the segment selected for a cleanup, 0 to 1.
  readonly chosen?: number;
}

// What only fills the volume: never cleaned, drawn quieter.
const MUTED: ReadonlySet<SliceKey> = new Set(["System", "Unknown"]);

interface Volume {
  readonly total: number;
  readonly used: number;
  readonly available: number;
  readonly purgeable: number;
}

const volumeOf = (view: MeasureView): Volume | null => {
  if (view.volume === null || view.volume.totalBytes <= 0) return null;
  const { totalBytes, usedBytes, availableBytes, purgeableBytes } = view.volume;
  // Purgeable is part of what is used: it comes out of it, not out of what is
  // available.
  const used = Math.min(usedBytes, totalBytes);
  const purgeable = Math.min(purgeableBytes, used);
  return { total: totalBytes, used: used - purgeable, available: availableBytes, purgeable };
};

const titled = (label: string, bytes: number) => `${label} · ${human(bytes)}`;

interface Sized {
  readonly key: SliceKey;
  readonly bytes: number;
}

// The categories with bytes, muted ones last, scaled to fit what is used;
// what they leave of it is System's.
const measuredParts = (view: MeasureView, used: number): ReadonlyArray<Sized> => {
  const shown = slices(view).filter((slice) => slice.status !== "Unavailable" && slice.bytes > 0);
  const ordered = [
    ...shown.filter((slice) => !MUTED.has(slice.key)),
    ...shown.filter((slice) => MUTED.has(slice.key)),
  ];
  if (ordered.length === 0) return [];
  const sum = ordered.reduce((total, slice) => total + slice.bytes, 0);
  const scale = sum > used ? used / sum : 1;
  const left = Math.max(0, used - sum * scale);
  const parts = ordered.map((slice) => ({
    key: slice.key,
    bytes: slice.bytes * scale + (slice.key === "System" ? left : 0),
  }));
  const hasSystem = parts.some((part) => part.key === "System");
  return hasSystem || left <= 0 ? parts : [...parts, { key: "System", bytes: left }];
};

const selectedWords = (bytes: number) => (bytes > 0 ? ` · ${human(bytes)} selected` : "");

const usedSegments = (
  view: MeasureView,
  volume: Volume,
  chosen: ReadonlyMap<StepCategory, number>,
): ReadonlyArray<BarSegment> => {
  const parts = measuredParts(view, volume.used);
  if (parts.length === 0) {
    return [
      {
        key: "used",
        fraction: volume.used / volume.total,
        kind: "used",
        category: null,
        title: titled("Used", volume.used),
      },
    ];
  }
  return parts.map((part) => {
    const selected = Math.min(part.bytes, chosen.get(part.key) ?? 0);
    return {
      key: part.key,
      fraction: part.bytes / volume.total,
      kind: MUTED.has(part.key) ? "muted" : "category",
      category: part.key,
      title: titled(LABELS[part.key], part.bytes) + selectedWords(selected),
      chosen: part.bytes > 0 ? selected / part.bytes : 0,
    };
  });
};

// The bar's segments, left to right; none when the volume could not be read.
export const diskBar = (
  view: MeasureView,
  chosen: ReadonlyMap<StepCategory, number> = new Map(),
): ReadonlyArray<BarSegment> => {
  const volume = volumeOf(view);
  if (volume === null) return [];
  const free = Math.max(0, volume.available);
  const rest: Array<BarSegment> = [];
  if (volume.purgeable > 0) {
    rest.push({
      key: "purgeable",
      fraction: volume.purgeable / volume.total,
      kind: "purgeable",
      category: null,
      title: titled("Purgeable (macOS frees it when needed)", volume.purgeable),
    });
  }
  if (free > 0) {
    rest.push({
      key: "available",
      fraction: free / volume.total,
      kind: "free",
      category: null,
      title: titled("Available", free),
    });
  }
  // Nothing used, nothing drawn for it.
  const used = usedSegments(view, volume, chosen).filter((segment) => segment.fraction > 0);
  return [...used, ...rest];
};
