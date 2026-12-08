// Report-only for stores that may hold what nothing downloads again (Maven, Ivy) or that a daemon
// holds (Gradle).
import { basename, dirname } from "node:path";
import { Effect } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim } from "../../claim.ts";
import type { Driver, FactsSchema, OwnedView, SurveyContext } from "../../driver.ts";
import { decodeFacts, executeEffect, verifyWith } from "../../effects.ts";
import { ActionKind } from "../../ids.ts";
import { rulesOf } from "../../rule.ts";
import { CleanWithTool, Report, RuleFacts, TrashContents } from "../../ruleActions.ts";
import { runningNames } from "../shared/probes.ts";
import { type Held, Notice, NoticeFacts } from "../shared/proposals.ts";
import { claimRules, proposeByRule, ruleIdOf, ruleOfClaim } from "../shared/ruleClaims.ts";
import {
  ANDROID,
  androidClaims,
  proposeAndroid,
  RemoveSystemImage,
  SystemImageFacts,
} from "./android.ts";
import {
  browserClaims,
  isBrowserOwner,
  OldBrowserFacts,
  proposeOldBrowser,
  TrashOldBrowser,
} from "./browsers.ts";
import {
  CacheFolderFacts,
  dotCacheClaims,
  isDotCacheOwner,
  proposeDotCache,
  TrashCacheFolder,
} from "./dotCache.ts";
import {
  CleanToolCache,
  EmptyWithTool,
  extraClaims,
  isExtra,
  proposeExtra,
  ToolCacheFacts,
  uvClean,
} from "./extras.ts";
import { locatedRules, locators } from "./locate.ts";
import { locate } from "./located.ts";
import { OldStoreFacts, oldStore, pnpmClaims, recheckPnpm, TrashOldStore } from "./pnpm.ts";
import { identityOf } from "../manifest.ts";

const IDENTITY = identityOf("packageManagers");
const ID = IDENTITY.id;

// Without its tool these caches still come back, so they go to the Trash.
// Not Go's module cache: its read-only files are go's to remove.
const TRASH_WITHOUT_TOOL = new Set(["npm-cache", "pip-cache", "uv-cache"]);

// npm's own folder around its cache (~/.npm: npx's packages, build helpers'
// downloads): npm's, measured with it; only its cache and logs have actions.
const npmHomeOf = (claims: ReadonlyArray<Claim>): ReadonlyArray<Claim> =>
  claims.flatMap((claim) => {
    if (ruleIdOf(claim) !== "npm-cache" || basename(claim.path) !== "_cacache") return [];
    const path = dirname(claim.path) as AbsolutePath;
    const evidence = { _tag: "Name", name: "npm", source: claim.path } as const;
    return [{ ...claim, path, strength: "Exact", evidence: [evidence], facet: "Data" }];
  });

const discover = (context: SurveyContext) =>
  Effect.gen(function* () {
    const rules = rulesOf(context.rules, ID);
    const pnpmRule = rules.find((rule) => rule.id === "pnpm-store");
    const pnpm = pnpmRule === undefined ? [] : yield* pnpmClaims(context, pnpmRule);
    const located = yield* Effect.forEach(locators, (locator) => locate(locator, rules, context));
    const globbed = yield* claimRules(
      rules.filter((rule) => !locatedRules.has(rule.id)),
      context.home,
    );
    const others = [
      ...(yield* browserClaims(context)),
      ...(yield* androidClaims(context)),
      ...(yield* extraClaims(context)),
    ];
    const named = [...pnpm, ...located.flat(), ...npmHomeOf(located.flat()), ...globbed, ...others];
    const dotCache = yield* dotCacheClaims(context, new Set(named.map((claim) => claim.path)));
    return [...named, ...dotCache];
  });

const proposeOne = (owned: OwnedView, one: Held, context: SurveyContext) =>
  Effect.gen(function* () {
    if (isExtra(one.claim)) return [yield* proposeExtra(one, context.now)];
    if (one.claim.facet === "old") return [oldStore(owned, one, context.now)];
    if (one.claim.facet === "unknown") return [];
    const rule = ruleOfClaim(one.claim, rulesOf(context.rules, ID));
    if (rule === undefined) return [];
    const byRule = yield* proposeByRule(one, rule, {
      map: owned.map,
      home: context.home,
      running: context.running,
      now: context.now,
      trashWithoutTool: TRASH_WITHOUT_TOOL.has(rule.id),
    });
    const clean = rule.id === "uv-cache" ? [uvClean(one, context.now)] : [];
    return [byRule, ...clean];
  });

const propose = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    if (isDotCacheOwner(owned)) {
      const running = yield* runningNames;
      return owned.claims.map((one) => proposeDotCache(owned, one, running, context.now));
    }
    if (isBrowserOwner(owned)) {
      return owned.claims.flatMap((one) => proposeOldBrowser(owned, one, context.now) ?? []);
    }
    if (owned.owner.key === ANDROID.key) {
      return yield* Effect.forEach(owned.claims, (one) => proposeAndroid(one, context.now));
    }
    const all = yield* Effect.forEach(owned.claims, (one) => proposeOne(owned, one, context));
    return all.flat().filter((proposal): proposal is ActionProposal => proposal !== null);
  });

export const packageManagersDriver: Driver = {
  ...IDENTITY,
  platforms: ["darwin", "linux"],
  actions: new Map<ActionKind, FactsSchema>([
    [CleanWithTool, RuleFacts],
    [TrashContents, RuleFacts],
    [Report, RuleFacts],
    [TrashOldStore, OldStoreFacts],
    [TrashCacheFolder, CacheFolderFacts],
    [TrashOldBrowser, OldBrowserFacts],
    [RemoveSystemImage, SystemImageFacts],
    [CleanToolCache, ToolCacheFacts],
    [EmptyWithTool, ToolCacheFacts],
    [Notice, NoticeFacts],
  ]),
  // Each tool is optional; a missing one simply claims nothing.
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover,
  propose,
  verify: (action, context) =>
    Effect.gen(function* () {
      yield* decodeFacts(packageManagersDriver, action);
      const asksPnpm =
        action.owner.key === "pnpm" &&
        (action.kind === TrashOldStore || action.kind === CleanWithTool);
      const recheck = asksPnpm ? recheckPnpm(action) : Effect.succeed(null);
      return yield* verifyWith(action, context, recheck);
    }),
  execute: (action) => executeEffect(ID, action),
};
