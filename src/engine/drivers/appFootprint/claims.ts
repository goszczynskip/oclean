// Apple's entries and unknown ones are not claimed: the residual (and the Apple-data driver) gets
// them. Shared group containers and vendor-team owners are never removed with one app.
import { Match, Schema } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { Claim, Evidence, OwnerRef, Strength } from "../../claim.ts";
import { DriverId, OwnerKey, TeamId } from "../../ids.ts";
import type { Classification, LibraryFolder } from "./classify.ts";
import type { InstalledBundle } from "./inventory.ts";

export const ID = DriverId.make("appFootprint");

export const LEFTOVER = "leftover:";
export const UNREADABLE = "unreadable";

export type Facet =
  | "Bundle"
  | "Data"
  | "Cache"
  | "OfflineCache"
  | "Logs"
  | "OldVersion"
  | "LaunchAgent"
  | "Leftover";

export const owner = (key: string, label: string): OwnerRef => ({
  driver: ID,
  key: OwnerKey.make(key),
  label,
});

export const appOwner = (app: InstalledBundle) => owner(app.bundleId, app.displayName ?? app.name);

const leftoverOwner = (identity: string) =>
  owner(`${LEFTOVER}${identity.toLowerCase()}`, `${identity} (not installed)`);

export const facetOf = (folder: LibraryFolder | "LaunchAgents"): Facet => {
  if (folder === "Caches" || folder === "Saved Application State") return "Cache";
  if (folder === "Logs") return "Logs";
  return folder === "LaunchAgents" ? "LaunchAgent" : "Data";
};

export interface How {
  readonly strength: Strength;
  readonly evidence: Evidence;
  readonly facet: Facet | null;
}

export const makeClaim = (path: AbsolutePath, who: OwnerRef, how: How): Claim => ({
  path,
  owner: who,
  strength: how.strength,
  evidence: [how.evidence],
  facet: how.facet,
  boundary: null,
});

const byName = (name: string, source: string): Evidence => ({ _tag: "Name", name, source });

// The claim a classification makes on a Library entry; null when it makes none.
export const claimFor = (
  found: Classification,
  path: AbsolutePath,
  folder: LibraryFolder | "LaunchAgents",
): Claim | null =>
  Match.valueTags(found, {
    Apple: () => null,
    Unknown: () => null,
    Unreadable: () =>
      makeClaim(path, owner(UNREADABLE, "Unreadable without Full Disk Access"), {
        strength: "Heuristic",
        evidence: byName(path, "unreadable"),
        facet: null,
      }),
    Owned: ({ app, strength, evidence }) =>
      makeClaim(path, appOwner(app), {
        strength,
        evidence,
        facet: facetOf(folder),
      }),
    Shared: ({ group, apps }) =>
      makeClaim(path, owner(`group:${group}`, `Shared by ${apps.join(", ")}`), {
        strength: "Exact",
        evidence: byName(group, "app group"),
        facet: "Data",
      }),
    Ambiguous: ({ teamId }) =>
      makeClaim(path, owner(`team:${teamId}`, `Apps of team ${teamId}`), {
        strength: "Heuristic",
        evidence: byName(teamId, "team id"),
        facet: "Data",
      }),
    // The team its container names goes with it, for OwnerAbsent.
    Leftover: ({ identity, evidence, teamId }) => {
      const claim = makeClaim(path, leftoverOwner(identity), {
        strength: "Heuristic",
        evidence,
        facet: "Leftover",
      });
      if (teamId === null || !Schema.is(TeamId)(teamId)) return claim;
      const team: Evidence = { _tag: "TeamId", teamId };
      return { ...claim, evidence: [evidence, team] as const };
    },
  });

// The bundle of every app the owner may have: not Apple's system apps.
export const bundleClaim = (app: InstalledBundle): Claim =>
  makeClaim(app.path, appOwner(app), {
    strength: "Exact",
    evidence: { _tag: "BundleId", bundleId: app.bundleId },
    facet: "Bundle",
  });
