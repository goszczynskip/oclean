// Who a top-level Library entry belongs to; the first rule that fires wins (the research's order):
//  1. Apple's own (com.apple.*, group.com.apple.*, TEAM.com.apple.*): not ours.
//  2. Containers: metadata identifier installed → its app; else application_bundle → that app;
//     else team installed → ambiguous (never removed); else a leftover. Metadata we may not read
//     (no Full Disk Access) → unreadable, never a leftover.
//  3. Group Containers: listed by installed bundles → shared (never removed with one app); by one
//     app → that app's; else an installed team prefix → ambiguous; else a leftover.
//  4. Exact bundle id. 5. Longest installed bundle-id prefix (<id>.ShipIt, <id>.helper).
//  6. Exact normalised name; never a substring. 7. Vendor folders. 8. LaunchAgents.
//  9. Bundle-id-shaped, nothing installed → a leftover, unless the protection list says never.
// 10. Anything else → unknown: the residual's.
import type { BundleId } from "../../../domain/primitives.ts";
import type { Evidence, Strength } from "../../claim.ts";
import { AppGroupId } from "../../ids.ts";
import { type InventoryIndex, normal } from "./appIndex.ts";
import type { InstalledBundle, MetadataRead } from "./inventory.ts";
import { neverALeftover } from "./protection.ts";

export type LibraryFolder =
  | "Containers"
  | "Group Containers"
  | "Application Support"
  | "Caches"
  | "Preferences"
  | "Saved Application State"
  | "HTTPStorages"
  | "WebKit"
  | "Logs";

export interface LibraryEntry {
  readonly folder: LibraryFolder;
  readonly name: string;
  // Read for Containers only; null elsewhere.
  readonly metadata: MetadataRead | null;
}

export type Classification =
  | { readonly _tag: "Apple" }
  | {
      readonly _tag: "Owned";
      readonly app: InstalledBundle;
      readonly strength: Strength;
      readonly evidence: Evidence;
    }
  | { readonly _tag: "Shared"; readonly group: string; readonly apps: ReadonlyArray<BundleId> }
  | { readonly _tag: "Ambiguous"; readonly teamId: string }
  | {
      readonly _tag: "Leftover";
      readonly identity: string;
      readonly evidence: Evidence;
      // What OwnerAbsent must find absent besides the identity.
      readonly teamId: string | null;
      readonly group: string | null;
    }
  | { readonly _tag: "Unreadable" }
  | { readonly _tag: "Unknown" };

const unknown: Classification = { _tag: "Unknown" };

const isApple = (name: string) =>
  /^(?:group\.|systemgroup\.)?com\.apple\./i.test(name) || /^[A-Z0-9]{10}\.com\.apple\./.test(name);

const isBundleIdShaped = (name: string) => /^[a-z0-9-]+(?:\.[A-Za-z0-9_-]+){2,}$/i.test(name);

// The id a file or folder name carries: Preferences/<id>.plist, <id>.savedState.
export const idOf = (name: string) => name.replace(/\.(?:plist|savedState|binarycookies)$/, "");

// The app a leftover's name stands for: <id>.ShipIt is <id>'s.
const leftoverIdentity = (id: string) => id.replace(/\.ShipIt$/, "");

const owned = (app: InstalledBundle, strength: Strength, evidence: Evidence): Classification => ({
  _tag: "Owned",
  app,
  strength,
  evidence,
});

const leftover = (
  identity: string,
  evidence: Evidence,
  ids: { readonly teamId?: string | null; readonly group?: string | null } = {},
): Classification =>
  neverALeftover(identity)
    ? unknown
    : {
        _tag: "Leftover",
        identity,
        evidence,
        teamId: ids.teamId ?? null,
        group: ids.group ?? null,
      };

const container = (read: MetadataRead | null, index: InventoryIndex): Classification => {
  if (read === null || read._tag === "Missing") return unknown;
  if (read._tag === "Unreadable") return { _tag: "Unreadable" };
  const meta = read.metadata;
  if (isApple(meta.identifier)) return { _tag: "Apple" };
  const evidence: Evidence = { _tag: "ContainerMetadata", ...meta };
  const bundle = index.byId.get(meta.identifier.toLowerCase());
  if (bundle !== undefined) return owned(index.top(bundle), "Exact", evidence);
  const path = meta.applicationBundle;
  const atPath =
    path === null || path.startsWith("/private/var/folders/") ? undefined : index.byPath.get(path);
  if (atPath !== undefined) return owned(index.top(atPath), "Exact", evidence);
  if (meta.teamId !== null && index.teams.has(meta.teamId))
    return { _tag: "Ambiguous", teamId: meta.teamId };
  return leftover(meta.identifier, evidence, { teamId: meta.teamId });
};

const group = (name: string, index: InventoryIndex): Classification => {
  const apps = index.groups.get(name) ?? [];
  const [only] = apps;
  if (apps.length === 1 && only !== undefined)
    return owned(only, "Exact", { _tag: "AppGroup", group: AppGroupId.make(name) });
  if (apps.length > 1)
    return { _tag: "Shared", group: name, apps: apps.map((app) => app.bundleId) };
  const team = name.split(".")[0] ?? "";
  if (index.teams.has(team)) return { _tag: "Ambiguous", teamId: team };
  const teamId = /^[A-Z0-9]{10}$/.test(team) ? team : null;
  return leftover(name, { _tag: "Name", name, source: "group container" }, { teamId, group: name });
};

// The longest installed bundle id that `id` extends, with two parts or more.
const byPrefix = (id: string, index: InventoryIndex) => {
  const parts = id.toLowerCase().split(".");
  for (let length = parts.length - 1; length >= 2; length -= 1) {
    const found = index.byId.get(parts.slice(0, length).join("."));
    if (found !== undefined) return found;
  }
  return null;
};

const byName = (name: string, index: InventoryIndex) =>
  index.byName.get(normal(name)) ?? index.byName.get(normal(name.replace(/-updater$/, "")));

const byIdOrName = (entry: LibraryEntry, index: InventoryIndex): Classification => {
  const id = idOf(entry.name);
  const exact = index.byId.get(id.toLowerCase());
  if (exact !== undefined)
    return owned(index.top(exact), "Exact", { _tag: "BundleId", bundleId: exact.bundleId });
  const prefix = byPrefix(id, index);
  if (prefix !== null) {
    const evidence: Evidence = { _tag: "BundleIdPrefix", bundleId: prefix.bundleId, name: id };
    return owned(index.top(prefix), "Heuristic", evidence);
  }
  const named = byName(entry.name, index);
  if (named !== undefined)
    return owned(named, "Heuristic", { _tag: "Name", name: entry.name, source: "app name" });
  if (!isBundleIdShaped(id)) return unknown;
  const identity = leftoverIdentity(id);
  return leftover(identity, { _tag: "Name", name: identity, source: "bundle-id-shaped" });
};

export const classify = (entry: LibraryEntry, index: InventoryIndex): Classification => {
  if (entry.folder === "Containers") return container(entry.metadata, index);
  if (isApple(entry.name)) return { _tag: "Apple" };
  if (entry.folder === "Group Containers") return group(entry.name, index);
  return byIdOrName(entry, index);
};
