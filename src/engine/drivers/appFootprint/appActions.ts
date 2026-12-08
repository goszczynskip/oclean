import type { ActionProposal } from "../../action.ts";
import type { OwnedView, SurveyContext } from "../../driver.ts";
import { guardsFor } from "../../rule.ts";
import type { Guard } from "../../guard.ts";
import type { InventoryIndex } from "./appIndex.ts";
import type { Facet } from "./claims.ts";
import {
  type AppFacts,
  ClearCaches,
  ClearOfflineCaches,
  RemoveOldVersions,
  ResetApp,
} from "./facts.ts";
import type { InstalledBundle } from "./inventory.ts";
import { type Held, trashProposal } from "./proposal.ts";
import { isDataProtected, isSystemCritical } from "./protection.ts";
import { needOf, profileOf } from "./profiles.ts";
import type { ActionKind } from "../../ids.ts";

// What a step of this kind needs of the app and every bundle nested in it (helpers, extensions),
// as the app's profile says: not running, its own processes only, or nothing (no guard).
export const notRunning = (
  app: InstalledBundle,
  index: InventoryIndex,
  kind: ActionKind,
): ReadonlyArray<Guard> => {
  const family = index.family(app);
  const bundleIds = family.map((one) => one.bundleId);
  const need = needOf(profileOf(bundleIds), kind);
  if (need === "NotNeeded") return [];
  return [
    {
      _tag: "ProcessNotRunning",
      bundleIds,
      names: [
        ...new Set(family.flatMap((one) => (one.executable === null ? [] : [one.executable]))),
      ],
      bundlePaths: [app.path],
      ...(need === "AppOnly" ? { helpers: "MayRun" as const } : {}),
    },
  ];
};

const withFacet = (owned: OwnedView, facets: ReadonlyArray<Facet>) =>
  owned.claims.filter((one) => facets.includes(one.claim.facet as Facet));

// For an app the protection list keeps out of generic sweeps, only what a
// rule names or what carries its exact bundle id counts as its cache.
const namedExactly = (held: Held) =>
  held.claim.evidence.some(
    (one) =>
      one._tag === "PathRule" ||
      one._tag === "BundleId" ||
      (one._tag === "Name" && one.source === "cache allow-list"),
  );

// What the rules naming these folders ask for besides the app not running
// (Adobe's media cache: no Adobe app running), once each.
const ruleGuards = (held: ReadonlyArray<Held>, context: SurveyContext) => {
  const guards = held.flatMap((one) =>
    one.claim.evidence.flatMap((evidence) => {
      if (evidence._tag !== "PathRule") return [];
      const rule = context.rules.find((candidate) => candidate.id === evidence.rule);
      return rule === undefined ? [] : guardsFor(rule, one.claim.path, context.now);
    }),
  );
  const unique = new Map(
    guards
      .filter((guard) => guard._tag !== "NotProtected")
      .map((guard) => [JSON.stringify(guard), guard]),
  );
  return [...unique.values()];
};

// Caches inside a container also need nothing in them open (Mole's
// container_open_handle).
const openHandles = (held: ReadonlyArray<Held>): ReadonlyArray<Guard> => {
  const [first, ...rest] = held
    .map((one) => one.claim.path)
    .filter((path) => path.includes("/Library/Containers/"));
  return first === undefined ? [] : [{ _tag: "NoOpenHandles", paths: [first, ...rest] }];
};

const facts = (app: InstalledBundle): AppFacts => ({ bundleId: app.bundleId, path: app.path });

const caches = (
  owned: OwnedView,
  app: InstalledBundle,
  guards: ReadonlyArray<Guard>,
  context: SurveyContext,
) => {
  const all = withFacet(owned, ["Cache", "Logs"]);
  const held = isDataProtected(app.bundleId) ? all.filter((one) => namedExactly(one)) : all;
  return trashProposal(owned, ClearCaches, held, {
    risk: "Low",
    regenerates: "Rebuilt",
    facts: facts(app),
    preselect: true,
    guards: [...guards, ...openHandles(held), ...ruleGuards(held, context)],
    why: `${owned.owner.label}'s caches and logs: the app rebuilds them; quit it first.`,
  });
};

const offline = (owned: OwnedView, app: InstalledBundle, guards: ReadonlyArray<Guard>) =>
  trashProposal(owned, ClearOfflineCaches, withFacet(owned, ["OfflineCache"]), {
    risk: "Medium",
    regenerates: "Redownloaded",
    facts: facts(app),
    preselect: false,
    guards,
    why: `${owned.owner.label}'s offline web caches (Service Worker): downloaded again, but what it keeps for offline use is gone until it syncs.`,
  });

const oldVersions = (owned: OwnedView, app: InstalledBundle, guards: ReadonlyArray<Guard>) =>
  trashProposal(owned, RemoveOldVersions, withFacet(owned, ["OldVersion"]), {
    risk: "Medium",
    // The app uses only the newest: nothing it needs goes.
    regenerates: "Unknown",
    facts: facts(app),
    preselect: false,
    guards,
    why: `Older versions of ${owned.owner.label}'s profile; it uses only the newest one.`,
  });

const reset = (owned: OwnedView, app: InstalledBundle, guards: ReadonlyArray<Guard>) => {
  if (isSystemCritical(app.bundleId)) return null;
  const held = withFacet(owned, ["Data", "Cache", "OfflineCache", "Logs", "OldVersion"]);
  return trashProposal(owned, ResetApp, held, {
    risk: "High",
    regenerates: "Lost",
    facts: facts(app),
    preselect: false,
    guards,
    why: `Everything ${owned.owner.label} keeps, the app stays: settings, logins and local data are gone; it starts as if new.`,
  });
};

export const keepingActions = (
  owned: OwnedView,
  app: InstalledBundle,
  index: InventoryIndex,
  context: SurveyContext,
): ReadonlyArray<ActionProposal | null> => {
  const guards = (kind: ActionKind) => notRunning(app, index, kind);
  return [
    caches(owned, app, guards(ClearCaches), context),
    offline(owned, app, guards(ClearOfflineCaches)),
    oldVersions(owned, app, guards(RemoveOldVersions)),
    reset(owned, app, guards(ResetApp)),
  ];
};
