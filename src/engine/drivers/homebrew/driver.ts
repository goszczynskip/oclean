// `brew cleanup` sizes itself by its own dry run (`brew cleanup -n`). Formulae `brew autoremove`
// would remove may be used outside Homebrew: reported. Verify runs the dry run again and stops when
// brew would now remove something not planned. Uninstalling formulae or casks is the apps driver's.
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { AbsolutePath, Bytes } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { Driver, FactsSchema, OwnedView, SurveyContext } from "../../driver.ts";
import { decodeFacts, executeEffect, verifyWith } from "../../effects.ts";
import { toolIdle } from "../../guard.ts";
import { Host } from "../../host.ts";
import { ActionKind, OwnerKey } from "../../ids.ts";
import { rulesOf } from "../../rule.ts";
import { RuleFacts, TrashContents } from "../../ruleActions.ts";
import { homebrewItems } from "../../rules/homebrew.ts";
import { proposeAllItems, TrashItems } from "../shared/items.ts";
import { pathFromTool } from "../shared/probes.ts";
import { type Held, Notice, NoticeFacts, toolProposal } from "../shared/proposals.ts";
import {
  claimRules,
  proposeByRule,
  ruleClaim,
  ruleIdOf,
  ruleOfClaim,
} from "../shared/ruleClaims.ts";
import { brewReports } from "./reports.ts";
import { cleanupItems, totalBytes } from "./output.ts";
import { identityOf } from "../manifest.ts";

const IDENTITY = identityOf("homebrew");
const ID = IDENTITY.id;
const Cleanup = ActionKind.make("BrewCleanup");
const PruneAll = ActionKind.make("BrewPruneAll");
const CleanupFacts = Schema.Struct({ paths: Schema.Array(Schema.String), bytes: Bytes });

const OWNER: OwnerRef = { driver: ID, key: OwnerKey.make("homebrew"), label: "Homebrew" };

const reported = (path: AbsolutePath, command: string, facet: string): Claim => ({
  path,
  owner: OWNER,
  strength: "Exact",
  evidence: [{ _tag: "ToolReported", command, said: path }],
  facet,
  boundary: null,
});

const discover = (context: SurveyContext) =>
  Effect.gen(function* () {
    const prefix = yield* pathFromTool(["brew", "--prefix"]);
    const cache = yield* pathFromTool(["brew", "--cache"]);
    if (prefix === null) return [];
    const downloads = rulesOf(context.rules, ID).find((rule) => rule.id === "homebrew-downloads");
    const downloadsAt = cache === null ? null : AbsolutePath.make(join(cache, "downloads"));
    const there = downloadsAt !== null && (yield* (yield* Host).exists(downloadsAt));
    const items = yield* claimRules(homebrewItems(prefix), context.home);
    return [
      reported(prefix, "brew --prefix", "Prefix"),
      ...(cache === null ? [] : [reported(cache, "brew --cache", "Cache")]),
      ...(there && downloads !== undefined ? [ruleClaim(downloadsAt, downloads) ?? []].flat() : []),
      ...items,
    ];
  });

const dryRun = (prune: boolean) =>
  Effect.gen(function* () {
    const argv = prune
      ? (["brew", "cleanup", "--prune=all", "-n"] as const)
      : (["brew", "cleanup", "-n"] as const);
    const said = yield* (yield* Host).run(argv).pipe(Effect.option);
    return Option.isSome(said) ? cleanupItems(said.value) : null;
  });

const guardsAt = (prefix: AbsolutePath) => [
  toolIdle("brew"),
  {
    _tag: "NoOpenHandles" as const,
    paths: [AbsolutePath.make(join(prefix, "var/homebrew/locks"))] as const,
  },
];

const cleanup = (owned: OwnedView, prefix: AbsolutePath, prune: boolean) =>
  Effect.gen(function* () {
    const items = yield* dryRun(prune);
    if (items === null || items.length === 0) return null;
    const cache = owned.claims.find((one) => one.claim.facet === "Cache")?.claim.path;
    const facts: typeof CleanupFacts.Encoded = {
      paths: items.map((item) => item.path),
      bytes: totalBytes(items),
    };
    const argv = prune
      ? (["brew", "cleanup", "--prune=all"] as const)
      : (["brew", "cleanup"] as const);
    return toolProposal(cache === undefined ? [prefix] : [prefix, cache], argv, {
      owner: OWNER,
      kind: prune ? PruneAll : Cleanup,
      frees: { _tag: "Known", bytes: totalBytes(items) },
      risk: "Low",
      regenerates: "Redownloaded",
      guards: guardsAt(prefix),
      facts,
      why: prune
        ? "Homebrew: old versions and every downloaded bottle; brew downloads a bottle again to reinstall it."
        : "Homebrew: old versions of formulae, downloads older than 120 days and its stale caches.",
    });
  });

const fromRules = (owned: OwnedView, context: SurveyContext, prefix: AbsolutePath) =>
  Effect.gen(function* () {
    const ruled = owned.claims.filter((one) => ruleIdOf(one.claim) !== null);
    const byRule = yield* Effect.forEach(ruled, (one: Held) => {
      const rule = ruleOfClaim(one.claim, rulesOf(context.rules, ID));
      return rule === undefined
        ? Effect.succeed(null)
        : proposeByRule(one, rule, { ...context, map: owned.map });
    });
    const items = yield* proposeAllItems(ruled, homebrewItems(prefix), context);
    return [...byRule, ...items];
  });

const propose = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const prefix = owned.claims.find((one) => one.claim.facet === "Prefix")?.claim.path;
    if (prefix === undefined) return [];
    const plain = yield* cleanup(owned, prefix, false);
    const all = yield* cleanup(owned, prefix, true);
    const more = all !== null && (plain === null || bytesOf(all) > bytesOf(plain)) ? all : null;
    const reports = yield* brewReports(OWNER, prefix);
    const ruled = yield* fromRules(owned, context, prefix);
    return [plain, more, ...ruled, ...reports].filter(
      (proposal): proposal is ActionProposal => proposal !== null,
    );
  });

const bytesOf = (proposal: ActionProposal) =>
  proposal.frees._tag === "Known" ? proposal.frees.bytes : 0;

// brew would now remove only what the owner saw.
const recheck = (action: ActionProposal, planned: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const items = yield* dryRun(action.kind === PruneAll);
    if (items === null) return "brew's dry run did not answer";
    const seen = new Set(planned);
    const added = items.filter((item) => !seen.has(item.path));
    return added.length === 0
      ? null
      : `brew would now also remove ${added.map((item) => item.path).join(", ")}`;
  });

// brew's cleanup is checked against the paths its dry run listed; the rest only decode.
const recheckOf = (action: ActionProposal) =>
  action.kind === Cleanup || action.kind === PruneAll
    ? decodeFacts(homebrewDriver, action, CleanupFacts).pipe(
        Effect.flatMap((planned) => recheck(action, planned.paths)),
      )
    : decodeFacts(homebrewDriver, action).pipe(Effect.as(null));

export const homebrewDriver: Driver = {
  ...IDENTITY,
  platforms: ["darwin", "linux"],
  actions: new Map<ActionKind, FactsSchema>([
    [Cleanup, CleanupFacts],
    [PruneAll, CleanupFacts],
    [TrashContents, RuleFacts],
    [TrashItems, RuleFacts],
    [Notice, NoticeFacts],
  ]),
  availability: Effect.gen(function* () {
    const there = yield* (yield* Host).onPath("brew");
    return there
      ? { _tag: "Available", version: "on PATH" }
      : { _tag: "Missing", hint: "Homebrew is not installed (https://brew.sh)" };
  }),
  discover,
  propose,
  verify: (action, context) => verifyWith(action, context, recheckOf(action)),
  execute: (action) => executeEffect(ID, action),
};
