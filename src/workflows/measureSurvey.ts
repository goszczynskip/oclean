// System is what Finder counts as used, less every other category, never less than the startup
// container's other volumes.
import {
  type MeasureEntry,
  measureEntry,
  type MeasureStatus,
  type Volume,
  volumeView,
} from "../domain/measure.ts";
import type { MeasureItem } from "../domain/measureItem.ts";
import { type MeasuredOwner, ownerBytes, ownerItems } from "../domain/measureOwner.ts";
import { AbsolutePath } from "../domain/primitives.ts";
import type { SurveyMeasured } from "../plan/types.ts";

const RESIDUAL = "residual";
const REPOS = "repos";

const statusOf = (owners: ReadonlyArray<MeasuredOwner>): MeasureStatus =>
  owners.every((owner) => owner.complete) ? "Complete" : "Partial";

const unreadableNote = (owners: ReadonlyArray<MeasuredOwner>) => {
  const count = owners.flatMap((owner) => owner.claims).filter((claim) => claim.unreadable).length;
  return count === 0 ? null : `${count} folder(s) could not be read; sizes are a lower bound`;
};

// A project (the repos driver's owner, keyed by its main repository) has its
// own entries, so the Projects view adds up; other owners belong to none.
const projectOf = (owner: MeasuredOwner) =>
  owner.driver === REPOS ? AbsolutePath.make(owner.key) : null;

// One entry per category (and project) the owners are in: their sums.
export const ownerEntries = (owners: ReadonlyArray<MeasuredOwner>): ReadonlyArray<MeasureEntry> =>
  [...Map.groupBy(owners, (owner) => `${owner.category}\u0000${projectOf(owner) ?? ""}`)].map(
    ([, mine]) =>
      measureEntry({
        category: mine[0]?.category ?? "Unknown",
        project: mine[0] === undefined ? null : projectOf(mine[0]),
        bytes: mine.reduce((total, owner) => total + ownerBytes(owner), 0),
        reclaimableBytes: mine.reduce((total, owner) => total + owner.reclaimableBytes, 0),
        potentialBytes: mine.reduce((total, owner) => total + owner.potentialBytes, 0),
        status: statusOf(mine),
        note: unreadableNote(mine),
      }),
  );

export interface FromSurvey {
  readonly owners: ReadonlyArray<MeasuredOwner>;
  readonly entries: ReadonlyArray<MeasureEntry>;
  readonly items: ReadonlyArray<MeasureItem>;
}

// The survey's owners, entries and items.
export const fromSurvey = (survey: SurveyMeasured | undefined): FromSurvey => {
  if (survey === undefined) return { owners: [], entries: [], items: [] };
  const owners = survey.owners;
  const named = owners.filter((owner) => owner.driver !== RESIDUAL);
  return {
    owners,
    entries: ownerEntries(owners),
    items: [...ownerItems(named), ...survey.candidates.filter((item) => item.bytes > 0)],
  };
};

// The System entry as the rest of the volume (see the top).
export const withSystemRest = (
  entries: ReadonlyArray<MeasureEntry>,
  volume: Volume | null,
): ReadonlyArray<MeasureEntry> => {
  if (volume === null) return entries;
  const system = entries.filter((entry) => entry.category === "System");
  const others = entries.filter((entry) => entry.category !== "System");
  const measured = others.reduce((total, entry) => total + entry.bytes, 0);
  const volumes = system.reduce((total, entry) => total + entry.bytes, 0);
  const rest = Math.max(volumes, volumeView(volume).usedBytes - measured);
  const note = system.find((entry) => entry.note !== null)?.note ?? null;
  return [
    ...others,
    measureEntry({
      category: "System",
      project: null,
      bytes: rest,
      reclaimableBytes: 0,
      status: system[0]?.status ?? "Complete",
      note,
    }),
  ];
};
