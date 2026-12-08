// The engine's own check of a proposal, whoever proposed it, is refusal.ts. No Node here: the plugin's
// window decodes proposals' parts.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { AbsolutePath, Bytes } from "../domain/primitives.ts";
import { type SafetyClass, safetyClassOf } from "../domain/safety.ts";
import { OwnerRef } from "./claim.ts";
import { NodeAt } from "./graph.ts";
import { Guard } from "./guard.ts";
import { ActionId, ActionKind } from "./ids.ts";

const Paths = Schema.NonEmptyArray(AbsolutePath);

export const ActionEffect = Schema.Union([
  // Move to the Trash: recoverable until the Trash is emptied.
  Schema.TaggedStruct("Trash", { paths: Paths }),
  // The tool's own command (pnpm store prune, brew cleanup): it knows its data.
  Schema.TaggedStruct("ToolCommand", {
    argv: Schema.NonEmptyArray(Schema.String),
    cwd: Schema.NullOr(AbsolutePath),
  }),
  // Remove the local copy of a cloud file; it downloads again on access.
  Schema.TaggedStruct("Evict", { paths: Paths }),
  // Nothing we run: what the owner can do, and where (an app's settings).
  Schema.TaggedStruct("ReportOnly", { hint: Schema.String, open: Schema.NullOr(Schema.String) }),
]);
export type ActionEffect = typeof ActionEffect.Type;

// External: reaches beyond this disk (a cloud account, a code host).
export const Risk = Schema.Literals(["Low", "Medium", "High", "External"]);
export type Risk = typeof Risk.Type;

// What happens to what it removes: rebuilt locally, downloaded again, gone.
export const Regenerates = Schema.Literals(["Rebuilt", "Redownloaded", "Lost", "Unknown"]);
export type Regenerates = typeof Regenerates.Type;

export const Frees = Schema.Union([
  Schema.TaggedStruct("Known", { bytes: Bytes }),
  // Only the tool knows, after it ran (pnpm store prune).
  Schema.TaggedStruct("Unknown", {}),
]);
export type Frees = typeof Frees.Type;

export const Consent = Schema.Literals(["Required", "Automatic"]);
export type Consent = typeof Consent.Type;

// Every item a driver offers has a Default action (light and safe: clear its
// caches, prune, erase) and may have a Deeper one (opt-in: uninstall, delete,
// remove what nobody knows) that replaces it for the same owner and targets.
// The owner picks one or the other, never both (modes.ts).
export const Mode = Schema.Literals(["Default", "Deeper"]);
export type Mode = typeof Mode.Type;

export const ActionProposal = Schema.Struct({
  id: ActionId,
  owner: OwnerRef,
  kind: ActionKind,
  // What it acts on; every target must be owned by `owner`.
  targets: Paths,
  effect: ActionEffect,
  risk: Risk,
  regenerates: Regenerates,
  frees: Frees,
  // What was true when planned, in the driver's own shape (decoded by the
  // driver's schema for this kind in verify).
  facts: Schema.Json,
  guards: Schema.Array(Guard),
  consent: Consent,
  // For the owner: what this does and why it is safe, in one or two sentences.
  why: Schema.String,
  // Missing means Default (modes.ts).
  mode: Schema.optionalKey(Mode),
  // A Deeper action names the Default action it replaces; null or missing
  // for a Default one.
  alternativeOf: Schema.optionalKey(Schema.NullOr(ActionId)),
  // A light pick (in the owner's Safe stop, stopRules.ts); missing means it is
  // derived (modes.ts preselectOf). Nothing is picked for the owner in advance.
  preselect: Schema.optionalKey(Schema.Boolean),
  // A longer explanation for a tooltip: what it removes, what comes back,
  // what is lost.
  details: Schema.optionalKey(Schema.NullOr(Schema.String)),
  // The node of its owner's graph it acts on, and whether it removes that
  // node whole (graph.ts); missing for owners without a graph.
  node: Schema.optionalKey(NodeAt),
  // False: offered, not due. The owner may remove the layer now (an active
  // repository's dependencies), choosing it in a measurement, but no run
  // plans it by itself; it is never a light pick and always waits for
  // consent. Missing means due.
  due: Schema.optionalKey(Schema.Boolean),
});
export type ActionProposal = typeof ActionProposal.Type;

// Safe or Destructive (domain/safety.ts), derived, never stored.
export const safetyOf = (proposal: ActionProposal): SafetyClass =>
  safetyClassOf({
    risk: proposal.risk,
    regenerates: proposal.regenerates,
    effect: proposal.effect._tag,
    facts: proposal.facts,
  });

export const isDue = (proposal: ActionProposal) => proposal.due !== false;

// `<driver>/<owner>/<kind>/<first target>`: the same action gets the same id
// from one survey to the next.
export const actionId = (owner: OwnerRef, kind: ActionKind, target: AbsolutePath) =>
  ActionId.make(`${owner.driver}/${owner.key}/${kind}/${target}`);

export const knownBytes = (frees: Frees): Bytes =>
  frees._tag === "Known" ? frees.bytes : Bytes.make(0);
