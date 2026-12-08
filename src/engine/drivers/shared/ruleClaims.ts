import { join } from "node:path";
import { Effect } from "effect";
import { isStrictlyUnder } from "../../../domain/paths.ts";
import type { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim, Evidence, OwnerRef, Strength } from "../../claim.ts";
import { sameOwner } from "../../claim.ts";
import type { Guard } from "../../guard.ts";
import { Host } from "../../host.ts";
import type { DriverId, RuleId } from "../../ids.ts";
import { type OwnershipMap, ownerOf } from "../../ownership.ts";
import { type PathRule, ruleFor, rulesOf, type RuleOwner } from "../../rule.ts";
import type { OwnedView, SurveyContext } from "../../driver.ts";
import { protectionReason, type Sheltered } from "../../protection.ts";
import { proposeFromRule } from "../../ruleActions.ts";
import { expandPattern, idleEntries } from "./probes.ts";
import type { Held } from "./proposals.ts";

const MINUTES_PER_DAY = 1440;

interface RuleLike {
  readonly id: RuleId;
  readonly owner: RuleOwner;
  readonly kind: string;
  readonly pattern: string;
}

// The owner a tool rule names; null for an app's rule (appFootprint's).
export const ruleOwner = (rule: RuleLike): OwnerRef | null =>
  rule.owner._tag === "Tool"
    ? { driver: rule.owner.driver, key: rule.owner.key, label: rule.owner.label }
    : null;

// A claim by a rule; `reported` puts the tool's own word first (Exact).
export const ruleClaim = (
  path: AbsolutePath,
  rule: RuleLike,
  reported?: Evidence,
): Claim | null => {
  const owner = ruleOwner(rule);
  if (owner === null) return null;
  const byRule: Evidence = { _tag: "PathRule", rule: rule.id };
  const strength: Strength = reported === undefined ? "Rule" : "Exact";
  return {
    path,
    owner,
    strength,
    evidence: reported === undefined ? [byRule] : [reported, byRule],
    facet: rule.kind,
    boundary: null,
  };
};

// Every folder the rules' globs find, claimed by its rule.
export const claimRules = (rules: ReadonlyArray<RuleLike>, home: AbsolutePath) =>
  Effect.forEach(rules, (rule) =>
    expandPattern(rule.pattern, home).pipe(
      Effect.map((paths) => paths.flatMap((path) => ruleClaim(path, rule) ?? [])),
    ),
  ).pipe(Effect.map((all) => all.flat()));

export const ruleIdOf = (claim: Claim): RuleId | null => {
  const evidence = claim.evidence.find((one) => one._tag === "PathRule");
  return evidence?._tag === "PathRule" ? evidence.rule : null;
};

export const ruleOfClaim = <R extends RuleLike>(claim: Claim, rules: ReadonlyArray<R>) =>
  rules.find((rule) => rule.id === ruleIdOf(claim));

// The entries of a claimed folder its owner may remove: its own, not claimed
// on their own, holding nobody's claim, and not protected (a download named
// like a password manager is left alone rather than refusing all the rest).
const freeEntries = (
  context: Sheltered & { readonly map: OwnershipMap },
  claim: Claim,
  entries: ReadonlyArray<AbsolutePath>,
): ReadonlyArray<AbsolutePath> =>
  entries.filter((entry) => {
    const map = context.map;
    if (map.claims.has(entry) || protectionReason(entry, context) !== null) return false;
    const owner = ownerOf(map, entry);
    if (owner === null || !sameOwner(owner.owner, claim.owner)) return false;
    return ![...map.claims.keys()].some((path) => isStrictlyUnder(path, entry));
  });

// The guards naming paths now name these.
export const retarget = (
  guards: ReadonlyArray<Guard>,
  paths: readonly [AbsolutePath, ...Array<AbsolutePath>],
): ReadonlyArray<Guard> =>
  guards.map((guard) => {
    if (guard._tag === "NotModifiedSince" || guard._tag === "NoOpenHandles") {
      return { ...guard, paths };
    }
    return guard;
  });

const idleDays = (rule: PathRule) => {
  const idle = rule.guards.find((guard) => guard._tag === "IdleFor");
  return idle?._tag === "IdleFor" ? idle.days : null;
};

// What the rule does here: its tool's command, the Trash when the tool is
// missing and the driver allows it, or nothing.
const effectiveRule = (rule: PathRule, trashWithoutTool: boolean) =>
  Effect.gen(function* () {
    if (rule.action._tag !== "ToolCommand") return rule;
    if (yield* (yield* Host).onPath(rule.action.argv[0])) return rule;
    return trashWithoutTool ? { ...rule, action: { _tag: "TrashContents" as const } } : null;
  });

const contentsOf = (held: Held, rule: PathRule, context: RuleContext) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(held.claim.path);
    const all = names.map((name) => join(held.claim.path, name) as AbsolutePath);
    const free = freeEntries(context, held.claim, all);
    const days = idleDays(rule);
    if (days === null) return { chosen: free, whole: free.length === all.length };
    const idle = yield* idleEntries(held.claim.path, days * MINUTES_PER_DAY);
    if (idle === null) return null;
    return { chosen: free.filter((path) => idle.has(path)), whole: false };
  });

interface RuleContext extends Sheltered {
  readonly map: OwnershipMap;
  readonly now: EpochSeconds;
  readonly trashWithoutTool?: boolean;
}

// The proposal for one claim of a rule; null when there is nothing to do.
export const proposeByRule = (held: Held, rule: PathRule, context: RuleContext) =>
  Effect.gen(function* () {
    const effective = yield* effectiveRule(rule, context.trashWithoutTool ?? false);
    if (effective === null) return null;
    const base = { rule: effective, claim: held.claim, own: held.own, now: context.now };
    if (effective.action._tag !== "TrashContents")
      return proposeFromRule({ ...base, contents: [] });
    const contents = yield* contentsOf(held, effective, context);
    const [first, ...rest] = contents?.chosen ?? [];
    if (contents === null || first === undefined) return null;
    const proposal = proposeFromRule({ ...base, contents: [first, ...rest] });
    if (proposal === null || contents.whole) return proposal;
    return {
      ...proposal,
      frees: { _tag: "Unknown" },
      guards: retarget(proposal.guards, [first, ...rest]),
    } satisfies ActionProposal;
  });

const isLiteral = (pattern: string) => !/[*?[{]/.test(pattern);

// A claim for each of the driver's rules that names one folder, where it is.
export const literalRuleClaims = (context: SurveyContext, driver: DriverId) =>
  claimRules(
    rulesOf(context.rules, driver).filter((rule) => isLiteral(rule.pattern)),
    context.home,
  );

// The proposal of a claim one of the driver's literal rules made; null for
// any other claim, or when there is nothing to do.
export const ruleProposal = (
  held: Held,
  owned: OwnedView,
  context: SurveyContext,
  driver: DriverId,
) =>
  Effect.gen(function* () {
    if (held.claim.evidence[0]?._tag !== "PathRule") return null;
    const rule = ruleFor(held.claim.path, rulesOf(context.rules, driver), context.home);
    if (rule === null || !isLiteral(rule.pattern)) return null;
    return yield* proposeByRule(held, rule, {
      map: owned.map,
      home: context.home,
      running: context.running,
      now: context.now,
    });
  });
