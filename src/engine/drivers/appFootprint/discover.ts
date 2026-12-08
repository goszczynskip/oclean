// Lists folders only; never sizes.
import { join } from "node:path";
import { Effect } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { Claim } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { Host } from "../../host.ts";
import type { PathRule } from "../../rule.ts";
import type { InventoryIndex } from "./appIndex.ts";
import { cachesIn } from "./caches.ts";
import { appOwner, bundleClaim, claimFor, makeClaim } from "./claims.ts";
import { classify, type LibraryFolder } from "./classify.ts";
import { AppInventory } from "./inventory.ts";
import { classifyAgent } from "./launchAgents.ts";
import { isAppleSystemApp, isDataProtected } from "./protection.ts";
import { expandPattern } from "../shared/probes.ts";
import { managerOf } from "./managed.ts";
import { vendorApps, vendorClaims } from "./vendor.ts";

const FOLDERS: ReadonlyArray<LibraryFolder> = [
  "Containers",
  "Group Containers",
  "Application Support",
  "Caches",
  "Preferences",
  "Saved Application State",
  "HTTPStorages",
  "WebKit",
  "Logs",
];

const at = (dir: string, ...names: ReadonlyArray<string>) => AbsolutePath.make(join(dir, ...names));

// Inside a container: its Caches, and Chromium's caches in its Application Support.
const containerInner = (claim: Claim) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const library = at(claim.path, "Data", "Library");
    const caches = (yield* host.exists(at(library, "Caches")))
      ? [{ path: at(library, "Caches"), facet: "Cache" as const, name: "Caches" }]
      : [];
    const support = at(library, "Application Support");
    const roots = (yield* host.list(support)).map((name) => at(support, name));
    const inner = yield* Effect.forEach(roots, cachesIn);
    return [...caches, ...inner.flat()];
  });

const allowListed = (name: string) => ({ _tag: "Name", name, source: "cache allow-list" }) as const;

// The rebuildable folders inside an installed app's data folder: in a
// container, its Caches and Chromium's caches in its Application Support;
// elsewhere, Chromium's caches in the folder itself. A container of an app
// the protection list keeps out of generic sweeps is left whole.
const innerOf = (claim: Claim, inContainer: boolean) =>
  Effect.gen(function* () {
    if (claim.facet !== "Data") return [];
    if (inContainer && isDataProtected(claim.owner.key)) return [];
    const found = inContainer ? yield* containerInner(claim) : yield* cachesIn(claim.path);
    return found.map((one) =>
      makeClaim(one.path, claim.owner, {
        strength: "Rule",
        evidence: allowListed(one.name),
        facet: one.facet,
      }),
    );
  });

// Product folders of a vendor folder nothing else claimed.
const vendorFolder = (
  folder: LibraryFolder,
  root: AbsolutePath,
  name: string,
  index: InventoryIndex,
) =>
  Effect.gen(function* () {
    if (folder !== "Application Support" && folder !== "Caches") return [];
    if (vendorApps(name, index).length === 0) return [];
    const children = (yield* (yield* Host).list(at(root, name))).filter(
      (one) => !one.startsWith("."),
    );
    const found = vendorClaims(name, children, index);
    const facet = folder === "Caches" ? "Cache" : "Data";
    if (found.whole !== null) {
      const evidence = { _tag: "Name", name, source: "vendor folder" } as const;
      return [
        makeClaim(at(root, name), appOwner(found.whole), {
          strength: "Heuristic",
          evidence,
          facet,
        }),
      ];
    }
    const products = found.children.map((match) =>
      makeClaim(at(root, name, match.child), appOwner(match.app), {
        strength: "Heuristic",
        evidence: match.evidence,
        facet,
      }),
    );
    const inner = yield* Effect.forEach(products, (claim) => innerOf(claim, false));
    return [...products, ...inner.flat()];
  });

const entryClaims = (
  folder: LibraryFolder,
  root: AbsolutePath,
  name: string,
  index: InventoryIndex,
) =>
  Effect.gen(function* () {
    const path = at(root, name);
    const metadata =
      folder === "Containers" ? yield* (yield* AppInventory).containerMetadata(path) : null;
    const found = classify({ folder, name, metadata }, index);
    const claim = claimFor(found, path, folder);
    if (claim === null) {
      return found._tag === "Unknown" ? yield* vendorFolder(folder, root, name, index) : [];
    }
    const owned = found._tag === "Owned";
    const inner =
      owned && (folder === "Containers" || folder === "Application Support")
        ? yield* innerOf(claim, folder === "Containers")
        : [];
    return [claim, ...inner];
  });

const folderClaims = (folder: LibraryFolder, home: AbsolutePath, index: InventoryIndex) =>
  Effect.gen(function* () {
    const root = at(home, "Library", folder);
    const names = (yield* (yield* Host).list(root)).filter((name) => !name.startsWith("."));
    const claims = yield* Effect.forEach(names, (name) => entryClaims(folder, root, name, index), {
      concurrency: 8,
    });
    return claims.flat();
  });

const agentClaims = (index: InventoryIndex) =>
  Effect.gen(function* () {
    const agents = yield* (yield* AppInventory).launchAgents;
    return agents.flatMap((agent) => {
      const claim = claimFor(classifyAgent(agent, index), agent.plist, "LaunchAgents");
      return claim === null ? [] : [claim];
    });
  });

// A rule's folder as a facet: Service Worker caches are offline caches.
const facetOfRule = (rule: PathRule) => {
  if (rule.kind === "Logs") return "Logs";
  return rule.pattern.endsWith("Service Worker/CacheStorage") ? "OfflineCache" : "Cache";
};

// The folders the app path rules name, for the installed app they name.
const ruleClaims = (context: SurveyContext, index: InventoryIndex) =>
  Effect.forEach(context.rules, (rule: PathRule) => {
    if (rule.owner._tag !== "App") return Effect.succeed([]);
    const found = rule.owner.bundleIds.map((id) => index.byId.get(id.toLowerCase())).find(Boolean);
    if (found === undefined) return Effect.succeed([]);
    const app = index.top(found);
    if (isAppleSystemApp(app.bundleId)) return Effect.succeed([]);
    const facet = facetOfRule(rule);
    return expandPattern(rule.pattern, context.home).pipe(
      Effect.map((paths) =>
        paths.map((path) =>
          makeClaim(path, appOwner(app), {
            strength: "Rule",
            evidence: { _tag: "PathRule", rule: rule.id },
            facet,
          }),
        ),
      ),
    );
  }).pipe(Effect.map((all) => all.flat()));

export const discoverFootprints = (context: SurveyContext, index: InventoryIndex) =>
  Effect.gen(function* () {
    const inLibrary = yield* Effect.forEach(FOLDERS, (folder) =>
      folderClaims(folder, context.home, index),
    );
    const library = inLibrary.flat();
    const bundles = index.apps
      .filter((app) => app.store !== "system" && !isAppleSystemApp(app.bundleId))
      .map((app) => bundleClaim(app));
    const managed = context.managed ?? [];
    return [
      ...bundles,
      ...library,
      ...(yield* agentClaims(index)),
      ...(yield* ruleClaims(context, index)),
    ].filter((claim) => managerOf(managed, context.home, claim.path, claim.owner) === undefined);
  });
