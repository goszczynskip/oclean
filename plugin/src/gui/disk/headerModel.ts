import type { MeasureJobState, MeasureView, VolumeNow } from "../../rpc.ts";
import { SLICE_ORDER, type SliceKey } from "../diskModel.ts";
import { human } from "../words.ts";
import { PURGEABLE, type RowKey } from "./listModel.ts";
import { type Expected, phaseItems } from "./measurePhases.ts";

export interface VolumeFigures {
  readonly total: number;
  readonly used: number;
  readonly available: number;
  readonly purgeable: number;
}

export interface HeaderFigures {
  readonly available: string;
  readonly total: string;
  readonly tooltip: string;
}

// The measured volume; before a measurement, the volume as the system says
// it now (free is what is available then).
export const figuresOf = (
  view: MeasureView | null,
  now: VolumeNow | null,
): VolumeFigures | null => {
  const volume = view?.volume ?? null;
  if (volume !== null && volume.totalBytes > 0) {
    return {
      total: volume.totalBytes,
      used: volume.usedBytes,
      available: volume.availableBytes,
      purgeable: volume.purgeableBytes,
    };
  }
  if (view === null && now !== null && now.totalBytes > 0) {
    const used = Math.max(0, now.totalBytes - now.freeBytes);
    return { total: now.totalBytes, used, available: now.freeBytes, purgeable: 0 };
  }
  return null;
};

export const headerFigures = (volume: VolumeFigures): HeaderFigures => {
  const purgeable =
    volume.purgeable > 0 ? ` + ${human(volume.purgeable)} the system can purge` : "";
  return {
    available: `${human(volume.available)} available`,
    total: `${human(volume.total)} total`,
    tooltip: `${human(volume.used)} used of ${human(volume.total)} · ${human(volume.available)} available${purgeable}`,
  };
};

// "Measuring (read-only) · Disk: 0.4 s · Owners: 0:12 / ~0:40".
export const measuringTip = (job: MeasureJobState, now: number, expected: Expected): string => {
  const phases = phaseItems(job, now, expected).map((item) =>
    item.detail === null
      ? `${item.label}: ${item.state.toLowerCase()}`
      : `${item.label}: ${item.detail}`,
  );
  return ["Measuring (read-only); the numbers shown are the last ones", ...phases].join(" · ");
};

const SLICES: ReadonlySet<string> = new Set(SLICE_ORDER);

const isSlice = (key: string): key is SliceKey => SLICES.has(key);

// The row a bar segment stands for (purgeable has its own row); null for
// used and available.
export const linkedKey = (segment: string): RowKey | null => {
  if (segment === "purgeable") return PURGEABLE;
  return isSlice(segment) ? segment : null;
};

// The bar segment a row stands for.
export const segmentOf = (key: RowKey): string => (key === PURGEABLE ? "purgeable" : key);

export type Hover = "hot" | "cold" | null;

// While a category is hovered, its segment and row are hot, the other
// segments cold; nothing hovered, nothing changes.
export const hoverOf = (key: string, hovered: RowKey | null): Hover => {
  if (hovered === null) return null;
  return key === segmentOf(hovered) ? "hot" : "cold";
};
