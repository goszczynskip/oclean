// Item rules name the things to remove themselves (an incomplete download, a saved window state)
// rather than a folder whose contents go; an item always goes to the Trash.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { dirname } from "node:path";
import { Effect, Schema } from "effect";
import { type AbsolutePath, EpochSeconds, NonNegativeInt } from "../../../domain/primitives.ts";
import type { Guard } from "../../guard.ts";
import { ActionKind } from "../../ids.ts";
import { protectionReason, type Sheltered } from "../../protection.ts";
import { guardsFor, PathRule } from "../../rule.ts";
import { RuleFacts } from "../../ruleActions.ts";
import { idleEntries } from "./probes.ts";
import { freesOf, type Held, nonEmpty, trashProposal } from "./proposals.ts";
import { retarget, ruleIdOf } from "./ruleClaims.ts";

const { action: _action, ...pathRuleFields } = PathRule.fields;

export const ItemRule = Schema.Struct({
  ...pathRuleFields,
  // Left alone this long before it may go; null: as soon as it is not in use.
  idleMinutes: Schema.NullOr(NonNegativeInt),
});
export type ItemRule = typeof ItemRule.Type;

export const TrashItems = ActionKind.make("TrashItems");

const asPathRule = (rule: ItemRule): PathRule => ({
  id: rule.id,
  owner: rule.owner,
  pattern: rule.pattern,
  kind: rule.kind,
  regenerates: rule.regenerates,
  risk: rule.risk,
  guards: rule.guards,
  action: { _tag: "TrashContents" },
  source: rule.source,
});

// The items still idle long enough, asked once per folder; null when find
// could not tell for some folder.
const idleOnes = (items: ReadonlyArray<AbsolutePath>, minutes: number) =>
  Effect.gen(function* () {
    const byFolder = Map.groupBy(items, (item) => dirname(item) as AbsolutePath);
    const found = yield* Effect.forEach([...byFolder.keys()], (dir) => idleEntries(dir, minutes));
    if (found.some((set) => set === null)) return null;
    return items.filter((item) => found.some((set) => set?.has(item)));
  });

const whyOf = (rule: ItemRule) => {
  const label = rule.owner._tag === "Tool" ? rule.owner.label : rule.owner.name;
  const left =
    rule.idleMinutes === null ? "" : `, left alone for ${describeMinutes(rule.idleMinutes)}`;
  return `${label}: ${rule.kind.toLowerCase()}${left}; ${comesBack[rule.regenerates]}.`;
};

const comesBack = {
  Rebuilt: "rebuilt when needed",
  Redownloaded: "downloaded again when needed",
  Lost: "not needed again",
  Unknown: "of unknown use",
} as const;

const describeMinutes = (minutes: number) => {
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return `${minutes} minutes`;
};

const guardsOf = (
  rule: ItemRule,
  items: readonly [AbsolutePath, ...Array<AbsolutePath>],
  now: EpochSeconds,
) => {
  const fromRule = guardsFor(asPathRule(rule), items[0], now).filter(
    (guard) => guard._tag !== "NotProtected",
  );
  const idle: ReadonlyArray<Guard> =
    rule.idleMinutes === null
      ? []
      : [
          {
            _tag: "NotModifiedSince",
            paths: items,
            since: EpochSeconds.make(Math.max(0, now - rule.idleMinutes * 60)),
            // Each item is its own (an app's metal cache): one in use is left out, not all.
            each: true,
          },
        ];
  return [...retarget(fromRule, items), ...idle];
};

// One proposal for a rule's items among the owner's claims; null when none
// is idle long enough (or find could not tell).
interface ItemContext extends Sheltered {
  readonly now: EpochSeconds;
}

const proposeItems = (claims: ReadonlyArray<Held>, rule: ItemRule, context: ItemContext) =>
  Effect.gen(function* () {
    const now = context.now;
    // A protected item is left out rather than refusing all the others.
    const mine = claims.filter(
      (held) =>
        ruleIdOf(held.claim) === rule.id && protectionReason(held.claim.path, context) === null,
    );
    const paths = mine.map((held) => held.claim.path);
    const idle = rule.idleMinutes === null ? paths : yield* idleOnes(paths, rule.idleMinutes);
    const items = nonEmpty(idle ?? []);
    const owner = mine[0]?.claim.owner;
    if (items === null || owner === undefined) return null;
    const chosen = mine.filter((held) => items.includes(held.claim.path));
    const facts: typeof RuleFacts.Encoded = { rule: rule.id, plannedAt: now };
    return trashProposal(items, {
      owner,
      kind: TrashItems,
      frees: freesOf(chosen.map((held) => held.own)),
      risk: rule.risk,
      regenerates: rule.regenerates,
      guards: guardsOf(rule, items, now),
      facts,
      why: whyOf(rule),
    });
  });

// Every item rule of these, proposed for the owner's claims.
export const proposeAllItems = (
  claims: ReadonlyArray<Held>,
  rules: ReadonlyArray<ItemRule>,
  context: ItemContext,
) =>
  Effect.forEach(rules, (rule) => proposeItems(claims, rule, context)).pipe(
    Effect.map((all) => all.filter((one) => one !== null)),
  );
