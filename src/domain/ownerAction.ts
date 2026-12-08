// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { Consent, Mode, Regenerates, Risk } from "../engine/action.ts";
import { NodeAt } from "../engine/graph.ts";
import { Guard } from "../engine/guard.ts";
import { ActionId, ActionKind } from "../engine/ids.ts";
import { AbsolutePath, Bytes } from "./primitives.ts";
import { SafetyClass, safetyClassOf } from "./safety.ts";

export const ActionEffectTag = Schema.Literals(["Trash", "ToolCommand", "Evict", "ReportOnly"]);

const Paths = Schema.NonEmptyArray(AbsolutePath);

// What its effect acts with besides its tag (the row's `effect`): the paths
// it trashes or evicts, or the tool's command.
export const EffectArgs = Schema.Union([
  Schema.Struct({ paths: Paths }),
  Schema.Struct({ argv: Schema.NonEmptyArray(Schema.String), cwd: Schema.NullOr(AbsolutePath) }),
]);
export type EffectArgs = typeof EffectArgs.Type;

// What a run needs to act on it that the rest of the row does not say: what
// it touches, its effect's arguments, the guards that must still hold when it
// runs, and whether it waits for consent. A run started from the measurement
// makes its step of these (engine/stepBridge.ts fromMeasured).
export const ActionAct = Schema.Struct({
  targets: Paths,
  effect: EffectArgs,
  guards: Schema.Array(Guard),
  consent: Consent,
});
export type ActionAct = typeof ActionAct.Type;

export const OwnerAction = Schema.Struct({
  id: ActionId,
  kind: ActionKind,
  mode: Mode,
  // The Default action a Deeper one replaces.
  alternativeOf: Schema.NullOr(ActionId),
  preselect: Schema.Boolean,
  risk: Risk,
  // What comes back of what it removes (with risk and effect: Safe or
  // Destructive, derived).
  regenerates: Regenerates,
  // Null when only the tool knows.
  frees: Schema.NullOr(Bytes),
  why: Schema.String,
  details: Schema.NullOr(Schema.String),
  effect: ActionEffectTag,
  hint: Schema.NullOr(Schema.String),
  open: Schema.NullOr(Schema.String),
  // The node of its owner's graph it acts on; null without a graph.
  node: Schema.NullOr(NodeAt),
  // Offered but not due: no run plans it; the owner chooses it here.
  due: Schema.Boolean,
  // The facts its driver planned it on (safety reads a merged pull request
  // in them).
  facts: Schema.Json,
  // Null for a report-only action, which runs nothing: it is never run from a
  // measurement.
  act: Schema.NullOr(ActionAct),
});
export type OwnerAction = typeof OwnerAction.Type;

// "ClearCaches" → "Clear caches": what an action does, in a few words.
export const actionLabel = (kind: string) => {
  const words = kind.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

// As a client reads it: with its words, and whether it is Safe or
// Destructive (derived, never stored).
const { facts: _stored, act: _act, ...shown } = OwnerAction.fields;
export const ItemAction = Schema.Struct({
  ...shown,
  label: Schema.String,
  safety: SafetyClass,
});
export type ItemAction = typeof ItemAction.Type;

export const itemActionOf = (action: OwnerAction): ItemAction => {
  const { facts: _facts, act: _acts, ...rest } = action;
  return { ...rest, label: actionLabel(action.kind), safety: safetyClassOf(action) };
};
