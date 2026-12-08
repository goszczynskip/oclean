// OpenCode's and Codex's worktrees are the repos driver's; credentials and configuration
// (auth.json, settings.json, ~/.config/*) are never claimed.
import { Effect } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Driver, FactsSchema, OwnedView, SurveyContext } from "../../driver.ts";
import { decodeFacts, executeEffect, verifyWith } from "../../effects.ts";
import { Host } from "../../host.ts";
import { ActionKind } from "../../ids.ts";
import { rulesOf } from "../../rule.ts";
import { RuleFacts, TrashContents } from "../../ruleActions.ts";
import { devToolDataItems } from "../../rules/devToolData.ts";
import { proposeAllItems, TrashItems } from "../shared/items.ts";
import { type Held, Notice, NoticeFacts } from "../shared/proposals.ts";
import { claimRules, proposeByRule, ruleIdOf, ruleOfClaim } from "../shared/ruleClaims.ts";
import {
  activeVersionOf,
  agentKeys,
  agentsClaims,
  OldVersionFacts,
  proposeAgent,
  TrashOldVersion,
} from "./agents.ts";
import {
  EditorDataFacts,
  editorClaims,
  editorGuard,
  editorParts,
  proposeEditor,
  TrashEditorData,
} from "./editors.ts";
import {
  OPENCODE,
  opencodeClaims,
  proposeOpencode,
  ToolDataFacts,
  TrashToolData,
  VacuumDatabase,
} from "./opencode.ts";
import { PluginFacts, PULUMI, proposePlugin, pulumiClaims, RemovePlugin } from "./pulumi.ts";
import { proposeTool, ToolCacheFacts, toolClaims, toolKeys, TrashToolCache } from "./tools.ts";
import { identityOf } from "../manifest.ts";

const IDENTITY = identityOf("devToolData");
const ID = IDENTITY.id;

const discover = (context: SurveyContext) =>
  Effect.gen(function* () {
    const rules = [...rulesOf(context.rules, ID), ...devToolDataItems];
    return [
      ...(yield* claimRules(rules, context.home)),
      ...(yield* opencodeClaims(context)),
      ...(yield* agentsClaims(context)),
      ...(yield* pulumiClaims(context)),
      ...(yield* editorClaims(context)),
      ...(yield* toolClaims(context)),
    ];
  });

// A rule's proposal, with the editor-closed guard for an editor's rules.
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
    if (proposal === null) return null;
    return { ...proposal, guards: [...proposal.guards, ...editorGuard(owned.owner.key)] };
  });

const byModule = (
  owned: OwnedView,
  one: Held,
  context: SurveyContext,
  active: AbsolutePath | null,
): Effect.Effect<ActionProposal | null, never, Host> => {
  const key = owned.owner.key;
  if (key === OPENCODE.key) return proposeOpencode(owned, one, context.now);
  if (key === PULUMI.key) return proposePlugin(one, context.now);
  if (toolKeys.has(key)) return proposeTool(one, context.now);
  if (agentKeys.has(key)) return Effect.succeed(proposeAgent(one, active, context.now));
  return Effect.succeed(null);
};

const propose = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const home = (yield* Host).home;
    const active = agentKeys.has(owned.owner.key)
      ? yield* activeVersionOf(owned.owner.key, home)
      : null;
    const ruled = owned.claims.filter((one) => ruleIdOf(one.claim) !== null);
    const mine = owned.claims.filter((one) => ruleIdOf(one.claim) === null);
    const fromRules = yield* Effect.forEach(ruled, (one) => byRule(owned, one, context));
    const fromModules = yield* Effect.forEach(mine, (one) => byModule(owned, one, context, active));
    const items = yield* proposeAllItems(ruled, devToolDataItems, context);
    const editors = editorParts.flatMap((part) => proposeEditor(mine, part, context.now) ?? []);
    return [...fromRules, ...fromModules, ...items, ...editors].filter(
      (proposal): proposal is ActionProposal => proposal !== null,
    );
  });

// An agent's version is not the one its link names now.
const recheck = (action: ActionProposal) =>
  Effect.gen(function* () {
    if (action.kind !== TrashOldVersion) return null;
    const active = yield* activeVersionOf(action.owner.key, (yield* Host).home);
    if (active === null) return "the version in use could not be read";
    return action.targets.includes(active) ? "this version is in use now" : null;
  });

export const devToolDataDriver: Driver = {
  ...IDENTITY,
  platforms: ["darwin"],
  actions: new Map<ActionKind, FactsSchema>([
    [TrashContents, RuleFacts],
    [TrashItems, RuleFacts],
    [VacuumDatabase, ToolDataFacts],
    [TrashToolData, ToolDataFacts],
    [TrashOldVersion, OldVersionFacts],
    [RemovePlugin, PluginFacts],
    [TrashEditorData, EditorDataFacts],
    [TrashToolCache, ToolCacheFacts],
    [Notice, NoticeFacts],
  ]),
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover,
  propose,
  verify: (action, context) =>
    Effect.gen(function* () {
      yield* decodeFacts(devToolDataDriver, action);
      return yield* verifyWith(action, context, recheck(action));
    }),
  execute: (action) => executeEffect(ID, action),
};
