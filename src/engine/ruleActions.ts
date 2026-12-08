// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Match, Schema } from "effect";
import { type AbsolutePath, Bytes, EpochSeconds } from "../domain/primitives.ts";
import { type ActionEffect, actionId, type ActionProposal, type Frees } from "./action.ts";
import type { Claim } from "./claim.ts";
import { ActionKind, RuleId } from "./ids.ts";
import type { Tally } from "./ownership.ts";
import { guardsFor, type PathRule } from "./rule.ts";

// What a rule-made action was planned on.
export const RuleFacts = Schema.Struct({ rule: RuleId, plannedAt: EpochSeconds });
export type RuleFacts = typeof RuleFacts.Type;

export const CleanWithTool = ActionKind.make("CleanWithTool");
export const TrashContents = ActionKind.make("TrashContents");
export const Report = ActionKind.make("Report");

export interface RuleMatch {
  readonly rule: PathRule;
  readonly claim: Claim;
  readonly own: Tally;
  // What is directly inside the claimed folder, for TrashContents.
  readonly contents: ReadonlyArray<AbsolutePath>;
  readonly now: EpochSeconds;
}

const effectOf = (match: RuleMatch): ActionEffect | null =>
  Match.valueTags(match.rule.action, {
    ToolCommand: ({ argv }): ActionEffect => ({ _tag: "ToolCommand", argv, cwd: null }),
    ReportOnly: ({ hint }): ActionEffect => ({ _tag: "ReportOnly", hint, open: null }),
    TrashContents: (): ActionEffect | null => {
      const [first, ...rest] = match.contents;
      return first === undefined ? null : { _tag: "Trash", paths: [first, ...rest] };
    },
  });

const kindOf = (effect: ActionEffect) => {
  if (effect._tag === "ToolCommand") return CleanWithTool;
  return effect._tag === "Trash" ? TrashContents : Report;
};

// A tool cleaning "everything" frees the folder; one that prunes only knows after.
const freesOf = (match: RuleMatch): Frees => {
  const all =
    match.rule.action._tag === "TrashContents" || match.rule.action._tag === "ToolCommand";
  const prunes =
    match.rule.action._tag === "ToolCommand" && match.rule.action.argv.includes("prune");
  return all && !prunes && match.own.complete
    ? { _tag: "Known", bytes: Bytes.make(match.own.bytes) }
    : { _tag: "Unknown" };
};

const whyOf = (rule: PathRule) => {
  const comesBack = {
    Rebuilt: "rebuilt when needed",
    Redownloaded: "downloaded again when needed",
    Lost: "not needed again",
    Unknown: "of unknown use",
  }[rule.regenerates];
  return `${rule.owner._tag === "App" ? rule.owner.name : rule.owner.label}: ${rule.kind.toLowerCase()}, ${comesBack}.`;
};

// The proposal for a match; null when there is nothing to do (an empty folder).
export const proposeFromRule = (match: RuleMatch): ActionProposal | null => {
  const effect = effectOf(match);
  if (effect === null) return null;
  const kind = kindOf(effect);
  const facts: typeof RuleFacts.Encoded = { rule: match.rule.id, plannedAt: match.now };
  return {
    id: actionId(match.claim.owner, kind, match.claim.path),
    owner: match.claim.owner,
    kind,
    targets: [match.claim.path],
    effect,
    risk: match.rule.risk,
    regenerates: match.rule.regenerates,
    frees: freesOf(match),
    facts,
    guards: guardsFor(match.rule, match.claim.path, match.now),
    consent: "Required",
    why: whyOf(match.rule),
  };
};
