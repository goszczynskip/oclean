// The driver decodes `facts` with its own schema for the kind (effects.ts decodeFacts) before verify
// trusts them. DriverAction waits for the owner, DriverChore runs at once: the machine decides
// consent by kind.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Option, Schema } from "effect";
import type { MeasuredAction } from "../domain/measuredActs.ts";
import { AbsolutePath } from "../domain/primitives.ts";
import {
  ActionEffect,
  actionId,
  type ActionProposal,
  Frees,
  Mode,
  Regenerates,
  Risk,
} from "./action.ts";
import { OwnerRef } from "./claim.ts";
import { NodeAt } from "./graph.ts";
import { Guard } from "./guard.ts";
import { ActionId, ActionKind, DriverId } from "./ids.ts";

const fields = {
  // The proposal's own id (with its detail: which branch); missing in steps
  // stored before it was kept, whose id is derived again.
  id: Schema.optionalKey(ActionId),
  driver: DriverId,
  kind: ActionKind,
  owner: OwnerRef,
  targets: Schema.NonEmptyArray(AbsolutePath),
  effect: ActionEffect,
  risk: Risk,
  regenerates: Regenerates,
  frees: Frees,
  guards: Schema.Array(Guard),
  facts: Schema.Json,
  // What the owner was told when consenting.
  why: Schema.String,
  mode: Schema.optionalKey(Mode),
  alternativeOf: Schema.optionalKey(Schema.NullOr(ActionId)),
  preselect: Schema.optionalKey(Schema.Boolean),
  details: Schema.optionalKey(Schema.NullOr(Schema.String)),
  node: Schema.optionalKey(NodeAt),
  due: Schema.optionalKey(Schema.Boolean),
};

export const DriverAction = Schema.TaggedStruct("DriverAction", fields);
export const DriverChore = Schema.TaggedStruct("DriverChore", fields);
export const DriverStepSpec = Schema.Union([DriverAction, DriverChore]);
export type DriverStepSpec = typeof DriverStepSpec.Type;

export interface DriverPlannedStep {
  // The step's subject: its first target, which the UI groups and keeps by.
  readonly subject: AbsolutePath;
  readonly spec: DriverStepSpec;
}

type Optional = Pick<
  ActionProposal,
  "mode" | "alternativeOf" | "preselect" | "details" | "node" | "due"
>;

// The optional fields that are there, and none that are not.
const optionalFields = (from: Optional): Optional => ({
  ...(from.mode === undefined ? {} : { mode: from.mode }),
  ...(from.alternativeOf === undefined ? {} : { alternativeOf: from.alternativeOf }),
  ...(from.preselect === undefined ? {} : { preselect: from.preselect }),
  ...(from.details === undefined ? {} : { details: from.details }),
  ...(from.node === undefined ? {} : { node: from.node }),
  ...(from.due === undefined ? {} : { due: from.due }),
});

// Null for a report-only proposal: nothing to run, so no step; it is shown.
export const toStep = (proposal: ActionProposal): DriverPlannedStep | null => {
  if (proposal.effect._tag === "ReportOnly") return null;
  const rest = {
    id: proposal.id,
    driver: proposal.owner.driver,
    kind: proposal.kind,
    owner: proposal.owner,
    targets: proposal.targets,
    effect: proposal.effect,
    risk: proposal.risk,
    regenerates: proposal.regenerates,
    frees: proposal.frees,
    guards: proposal.guards,
    facts: proposal.facts,
    why: proposal.why,
    ...optionalFields(proposal),
  };
  const spec: DriverStepSpec =
    proposal.consent === "Required"
      ? { _tag: "DriverAction", ...rest }
      : { _tag: "DriverChore", ...rest };
  return { subject: proposal.targets[0], spec };
};

// The proposal a stored step was made from; its id is derived again.
export const fromStep = (spec: DriverStepSpec): ActionProposal => ({
  id: spec.id ?? actionId(spec.owner, spec.kind, spec.targets[0]),
  owner: spec.owner,
  kind: spec.kind,
  targets: spec.targets,
  effect: spec.effect,
  risk: spec.risk,
  regenerates: spec.regenerates,
  frees: spec.frees,
  facts: spec.facts,
  guards: spec.guards,
  consent: spec._tag === "DriverAction" ? "Required" : "Automatic",
  why: spec.why,
  ...optionalFields(spec),
});

const decodeEffect = Schema.decodeUnknownOption(ActionEffect);

// The proposal a measurement kept, made again from its row: what the row
// says, with what it keeps for acting (`act`). None for a report-only action.
const measuredProposal = (action: MeasuredAction): ActionProposal | null => {
  const { act } = action;
  if (act === null) return null;
  const effect = decodeEffect({ _tag: action.effect, ...act.effect });
  if (Option.isNone(effect)) return null;
  return {
    id: action.id,
    owner: action.owner,
    kind: action.kind,
    targets: act.targets,
    effect: effect.value,
    risk: action.risk,
    regenerates: action.regenerates,
    frees: action.frees === null ? { _tag: "Unknown" } : { _tag: "Known", bytes: action.frees },
    facts: action.facts,
    guards: act.guards,
    consent: act.consent,
    why: action.why,
    mode: action.mode,
    alternativeOf: action.alternativeOf,
    preselect: action.preselect,
    details: action.details,
    ...(action.node === null ? {} : { node: action.node }),
    due: action.due,
  };
};

// The step a run started from the measurement makes of a kept action.
export const fromMeasured = (action: MeasuredAction): DriverPlannedStep | null => {
  const proposal = measuredProposal(action);
  return proposal === null ? null : toStep(proposal);
};
