// macOS's own data, as System Settings → Storage counts it. ~/Library/Logs per decision 9 (an
// app's own Logs/<name> is claimed deeper by its app). System-wide logs and caches need an
// administrator: reported, never run unattended.
import { Effect } from "effect";
import type { ActionProposal } from "../../action.ts";
import type { Driver, FactsSchema, OwnedView, SurveyContext } from "../../driver.ts";
import { decodeFacts, executeEffect, verifyWith } from "../../effects.ts";
import type { Guard } from "../../guard.ts";
import { ActionKind } from "../../ids.ts";
import { rulesOf } from "../../rule.ts";
import { Report, RuleFacts, TrashContents } from "../../ruleActions.ts";
import { appleDataItems } from "../../rules/appleData.ts";
import { adminOwners } from "../../rules/system.ts";
import { proposeAllItems, TrashItems } from "../shared/items.ts";
import { type Held, Notice, NoticeFacts } from "../shared/proposals.ts";
import { claimRules, proposeByRule, ruleIdOf, ruleOfClaim } from "../shared/ruleClaims.ts";
import { placeClaims, proposePlace } from "./places.ts";
import { identityOf } from "../manifest.ts";

const IDENTITY = identityOf("appleData");
const ID = IDENTITY.id;

const discover = (context: SurveyContext) =>
  Effect.gen(function* () {
    const rules = [...rulesOf(context.rules, ID), ...appleDataItems];
    return [...(yield* claimRules(rules, context.home)), ...(yield* placeClaims(context))];
  });

const admin = (owned: OwnedView): ReadonlyArray<Guard> =>
  adminOwners.has(owned.owner.key)
    ? [{ _tag: "AdminRequired", reason: `${owned.owner.label} belong to the system` }]
    : [];

const byRule = (owned: OwnedView, one: Held, context: SurveyContext) =>
  Effect.gen(function* () {
    const rule = ruleOfClaim(one.claim, rulesOf(context.rules, ID));
    if (rule === undefined) return null;
    const proposal = yield* proposeByRule(one, rule, {
      map: owned.map,
      home: context.home,
      running: context.running,
      now: context.now,
    });
    return proposal === null
      ? null
      : { ...proposal, guards: [...proposal.guards, ...admin(owned)] };
  });

const propose = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const ruled = owned.claims.filter((one) => ruleIdOf(one.claim) !== null);
    const placed = owned.claims.filter((one) => ruleIdOf(one.claim) === null);
    const fromRules = yield* Effect.forEach(ruled, (one) => byRule(owned, one, context));
    const items = yield* proposeAllItems(ruled, appleDataItems, context);
    const places = yield* Effect.forEach(placed, proposePlace);
    return [...fromRules, ...items, ...places.flat()].filter(
      (proposal): proposal is ActionProposal => proposal !== null,
    );
  });

export const appleDataDriver: Driver = {
  ...IDENTITY,
  platforms: ["darwin"],
  actions: new Map<ActionKind, FactsSchema>([
    [TrashContents, RuleFacts],
    [Report, RuleFacts],
    [TrashItems, RuleFacts],
    [Notice, NoticeFacts],
  ]),
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover,
  propose,
  verify: (action, context) =>
    Effect.gen(function* () {
      yield* decodeFacts(appleDataDriver, action);
      return yield* verifyWith(action, context, Effect.succeed(null));
    }),
  execute: (action) => executeEffect(ID, action),
};
