// Names that only mean "cache" next to Chromium's own (Cache, CachedData) count only when an
// unmistakable one (Code Cache, GPUCache, Dawn*, …) is beside them, as Mole's marker check does.
// Service Worker caches come back, but an offline-first app loses its offline copy until it syncs.
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12: the Chromium cache names and the marker rule of
// lib/clean/user.sh:2685-3020 (S61); versioned profiles and partitions from
// our own research (app-footprints.md §2).
import { join } from "node:path";
import { Effect } from "effect";
import { selectsAnyForDeletion } from "../../../domain/pathPattern.ts";
import { AbsolutePath } from "../../../domain/primitives.ts";
import { Host } from "../../host.ts";

type CacheFacet = "Cache" | "OfflineCache" | "Logs" | "OldVersion";

interface FoundCache {
  readonly path: AbsolutePath;
  readonly facet: CacheFacet;
  // The allow-listed name it was found by ("GPUCache", "v41").
  readonly name: string;
}

// Unmistakably Chromium's caches.
const markerCaches = new Set([
  "Code Cache",
  "GPUCache",
  "DawnCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GraphiteDawnCache",
  "GrShaderCache",
  "ShaderCache",
  "GPUPersistentCache",
  "component_crx_cache",
  "extensions_crx_cache",
]);

// Caches only beside a marker: alone, the name proves nothing.
const besideMarker = new Set(["Cache", "CachedData", "CachedExtensionVSIXs"]);

// Folders that hold another user-data folder or profile.
const profileGlobs = [
  "Partitions",
  "Default",
  "Profile *",
  "User Data",
  "Guest Profile",
  "System Profile",
  "sessionData",
  "DesktopProfile",
];

const MAX_DEPTH = 4;

// v43 → 43; null for any other name.
export const versionOf = (name: string): number | null => {
  if (!name.startsWith("v")) return null;
  const number = Number(name.slice(1));
  return name.length > 1 && Number.isInteger(number) && number >= 0 ? number : null;
};

// The current version folder and the older ones, when there are two or more.
export const versions = (names: ReadonlyArray<string>) => {
  const found = names.flatMap((name) => {
    const version = versionOf(name);
    return version === null ? [] : [{ name, version }];
  });
  if (found.length < 2) return { current: null, older: [] };
  const sorted = found.toSorted((a, b) => b.version - a.version);
  const [current, ...older] = sorted;
  return { current: current?.name ?? null, older: older.map((one) => one.name) };
};

const at = (dir: AbsolutePath, ...names: ReadonlyArray<string>) =>
  AbsolutePath.make(join(dir, ...names));

// Two-level allow-list entries: Crashpad/completed, Service Worker/*.
const nested = (dir: AbsolutePath, names: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const found: Array<FoundCache> = [];
    if (names.has("Crashpad") && (yield* host.list(at(dir, "Crashpad"))).includes("completed")) {
      found.push({ path: at(dir, "Crashpad", "completed"), facet: "Logs", name: "Crashpad" });
    }
    if (names.has("Service Worker")) {
      const inner = yield* host.list(at(dir, "Service Worker"));
      for (const name of ["CacheStorage", "ScriptCache"].filter((one) => inner.includes(one))) {
        found.push({ path: at(dir, "Service Worker", name), facet: "OfflineCache", name });
      }
    }
    return found;
  });

// What this one folder holds directly.
const here = (dir: AbsolutePath, names: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const has = new Set(names);
    const marked = names.some((name) => markerCaches.has(name));
    const direct = names
      .filter((name) => markerCaches.has(name) || (marked && besideMarker.has(name)))
      .map((name): FoundCache => ({ path: at(dir, name), facet: "Cache", name }));
    const deeper = marked ? yield* nested(dir, has) : [];
    return [...direct, ...deeper];
  });

// Where to look next: profiles and partitions, and the current version only.
const nextDirs = (dir: AbsolutePath, names: ReadonlyArray<string>, inPartitions: boolean) => {
  const { current } = versions(names);
  const profiles = names.filter(
    (name) => inPartitions || selectsAnyForDeletion(name, profileGlobs),
  );
  return [...profiles, ...(current === null ? [] : [current])].map((name) => ({
    dir: at(dir, name),
    inPartitions: name === "Partitions",
  }));
};

const walk = (
  dir: AbsolutePath,
  depth: number,
  inPartitions: boolean,
): Effect.Effect<ReadonlyArray<FoundCache>, never, Host> =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(dir);
    const found = yield* here(dir, names);
    // Only inside a profile folder: v1, v2 at an app's top may be its data.
    const older = (depth === 0 ? [] : versions(names).older).map((name): FoundCache => ({
      path: at(dir, name),
      facet: "OldVersion",
      name,
    }));
    if (depth >= MAX_DEPTH) return [...found, ...older];
    const below = yield* Effect.forEach(nextDirs(dir, names, inPartitions), (next) =>
      walk(next.dir, depth + 1, next.inPartitions),
    );
    return [...found, ...older, ...below.flat()];
  });

// The rebuildable folders inside one app's data folder (Application
// Support/<app>, or the same inside its container).
export const cachesIn = (root: AbsolutePath) => walk(root, 0, false);
