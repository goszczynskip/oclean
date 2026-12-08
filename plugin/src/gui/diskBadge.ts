import type { MeasureView, VolumeNow } from "../rpc.ts";
import type { DiskIcon } from "./ui/icons.ts";
import { measuredAt } from "./diskModel.ts";
import { shortSize } from "./measureModel.ts";

const THRESHOLDS = [0.5, 0.7, 0.85, 0.95] as const;

const LEVELS: ReadonlyArray<DiskIcon> = ["disk0", "disk1", "disk2", "disk3", "disk4"];

// The share of the volume in use; null when it is not known.
const usedFraction = (view: MeasureView | null | undefined) => {
  const volume = view?.volume;
  if (volume === null || volume === undefined || volume.totalBytes <= 0) return null;
  return volume.usedBytes / volume.totalBytes;
};

export const diskIconOf = (view: MeasureView | null | undefined, measuring: boolean): DiskIcon => {
  if (measuring) return "diskMeasuring";
  const used = usedFraction(view);
  if (used === null) return "diskEmpty";
  const level = THRESHOLDS.filter((threshold) => used >= threshold).length;
  return LEVELS[level] ?? "disk4";
};

const reclaimPart = (view: MeasureView) =>
  view.reclaimableBytes > 0 ? `~${shortSize(view.reclaimableBytes)} to reclaim` : null;

// "Disk · 64 GB available · ~17 GB to reclaim", available as Finder counts it;
// before the first measurement, "Disk · 57 GB free · not measured yet", the
// free space as statfs says it.
export const badgeLabel = (
  view: MeasureView | null | undefined,
  measuring: boolean,
  volume: VolumeNow | null = null,
) => {
  if (measuring) return "Disk · measuring…";
  if (view === undefined) return "Disk";
  if (view === null) {
    const free = volume === null ? null : `${shortSize(volume.freeBytes)} free`;
    return ["Disk", free, "not measured yet"].filter((part) => part !== null).join(" · ");
  }
  const free = view.volume === null ? null : `${shortSize(view.volume.availableBytes)} available`;
  return ["Disk", free, reclaimPart(view)].filter((part) => part !== null).join(" · ");
};

// "64 GB available of 494 GB · ~17 GB to reclaim · measured 3 h ago".
export const badgeTitle = (
  view: MeasureView | null | undefined,
  measuring: boolean,
  nowSeconds: number,
) => {
  if (view === undefined || view === null) {
    return measuring ? "Measuring the disk (read-only)…" : "The disk has not been measured yet";
  }
  const free =
    view.volume === null
      ? null
      : `${shortSize(view.volume.availableBytes)} available of ${shortSize(view.volume.totalBytes)}`;
  const said = measuredAt(view.takenAt, nowSeconds);
  const age = `${said.charAt(0).toLowerCase()}${said.slice(1)}`;
  const parts = [free, reclaimPart(view), measuring ? "measuring…" : age];
  return parts.filter((part) => part !== null).join(" · ");
};
