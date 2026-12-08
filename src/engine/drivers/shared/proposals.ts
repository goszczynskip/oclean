// The engine's rules (NotProtected on every path, ToolAvailable for a command, report-only never a
// step) are added here once, not per driver.
import { Schema } from "effect";
import { type AbsolutePath, Bytes } from "../../../domain/primitives.ts";
import {
  actionId,
  type ActionProposal,
  type Frees,
  type Regenerates,
  type Risk,
} from "../../action.ts";
import type { OwnerRef } from "../../claim.ts";
import type { OwnedView } from "../../driver.ts";
import type { Guard } from "../../guard.ts";
import { ActionId, ActionKind } from "../../ids.ts";
import type { Tally } from "../../ownership.ts";
import type { ActionEffect } from "../../action.ts";

export type Held = OwnedView["claims"][number];
export type Paths = readonly [AbsolutePath, ...Array<AbsolutePath>];

// Report-only proposals: what the owner can do, and where.
export const Notice = ActionKind.make("Notice");
// Whatever a notice wants to show beside its hint (sizes, names).
export const NoticeFacts = Schema.Json;

export const nonEmpty = <A>(items: ReadonlyArray<A>): readonly [A, ...Array<A>] | null => {
  const [first, ...rest] = items;
  return first === undefined ? null : [first, ...rest];
};

// What removing these tallies frees: known only when every one is complete.
export const freesOf = (tallies: ReadonlyArray<Tally>): Frees =>
  tallies.every((tally) => tally.complete)
    ? { _tag: "Known", bytes: Bytes.make(tallies.reduce((sum, tally) => sum + tally.bytes, 0)) }
    : { _tag: "Unknown" };

interface Common {
  readonly owner: OwnerRef;
  readonly kind: ActionKind;
  readonly frees: Frees;
  readonly risk: Risk;
  readonly regenerates: Regenerates;
  readonly guards: ReadonlyArray<Guard>;
  readonly facts: Schema.Json;
  readonly why: string;
}

export const trashProposal = (paths: Paths, common: Common): ActionProposal => ({
  id: actionId(common.owner, common.kind, paths[0]),
  owner: common.owner,
  kind: common.kind,
  targets: paths,
  effect: { _tag: "Trash", paths },
  risk: common.risk,
  regenerates: common.regenerates,
  frees: common.frees,
  facts: common.facts,
  guards: [{ _tag: "NotProtected", paths }, ...common.guards],
  consent: "Required",
  why: common.why,
});

export const toolProposal = (
  targets: Paths,
  argv: readonly [string, ...Array<string>],
  common: Common,
): ActionProposal => ({
  id: actionId(common.owner, common.kind, targets[0]),
  owner: common.owner,
  kind: common.kind,
  targets,
  effect: { _tag: "ToolCommand", argv, cwd: null },
  risk: common.risk,
  regenerates: common.regenerates,
  frees: common.frees,
  facts: common.facts,
  guards: [
    { _tag: "NotProtected", paths: targets },
    { _tag: "ToolAvailable", tool: argv[0] },
    ...common.guards,
  ],
  consent: "Required",
  why: common.why,
});

interface NoticeSpec {
  readonly owner: OwnerRef;
  readonly target: AbsolutePath;
  readonly hint: string;
  // An app, a folder or a System Settings URL that opens where to act.
  readonly open?: string;
  readonly risk?: Risk;
  readonly regenerates?: Regenerates;
  readonly frees?: Frees;
  readonly guards?: ReadonlyArray<Guard>;
  readonly facts?: Schema.Json;
  // A second notice on the same folder needs its own id.
  readonly detail?: string;
}

export const notice = (spec: NoticeSpec): ActionProposal => {
  const id = actionId(spec.owner, Notice, spec.target);
  return {
    id: spec.detail === undefined ? id : ActionId.make(`${id}#${spec.detail}`),
    owner: spec.owner,
    kind: Notice,
    targets: [spec.target],
    effect: { _tag: "ReportOnly", hint: spec.hint, open: spec.open ?? null },
    risk: spec.risk ?? "Low",
    regenerates: spec.regenerates ?? "Unknown",
    frees: spec.frees ?? { _tag: "Unknown" },
    facts: spec.facts ?? {},
    guards: spec.guards ?? [],
    consent: "Automatic",
    why: spec.hint,
  };
};

export const notProtected = (path: AbsolutePath): Guard => ({
  _tag: "NotProtected",
  paths: [path],
});

// What a proposal says of its mode: the deeper one names the default it is an
// alternative to, so the UI shows both as one item and counts the chosen one.
export type ModeFacts = Pick<ActionProposal, "mode" | "alternativeOf" | "preselect">;

export const defaultMode: ModeFacts = { mode: "Default" };

// The deeper way with nothing gentler to offer for the item: its only mode,
// never a light pick (a Deeper action must replace a Default one).
export const onlyChoice: ModeFacts = { mode: "Default", preselect: false };

export const deeperThan = (alternativeOf: ActionProposal): ModeFacts => ({
  mode: "Deeper",
  alternativeOf: alternativeOf.id,
});

interface ProposalOf {
  readonly owner: OwnerRef;
  readonly kind: ActionKind;
  readonly target: AbsolutePath;
  // More paths the same action frees (a VM's disk next to its folder).
  readonly alsoTargets?: ReadonlyArray<AbsolutePath>;
  readonly effect: ActionEffect;
  readonly frees: Frees;
  readonly facts: Schema.JsonObject;
  readonly mode?: ModeFacts;
  readonly guards: ReadonlyArray<Guard>;
  readonly why: string;
  readonly risk?: Risk;
  readonly regenerates?: Regenerates;
  // False: offered, not due (only chosen in a measurement); missing: due.
  readonly due?: boolean;
}

// One action that waits for the owner's consent, as given.
export const proposalOf = (given: ProposalOf): ActionProposal => ({
  id: actionId(given.owner, given.kind, given.target),
  owner: given.owner,
  kind: given.kind,
  targets: [given.target, ...(given.alsoTargets ?? [])],
  effect: given.effect,
  risk: given.risk ?? "Low",
  regenerates: given.regenerates ?? "Rebuilt",
  frees: given.frees,
  facts: given.facts,
  guards: given.guards,
  consent: "Required",
  why: given.why,
  ...given.mode,
  ...(given.due === false ? { due: false } : {}),
});

// A claimed folder to the Trash, whole.
export const trashOf = (one: Held, given: Omit<ProposalOf, "target" | "effect" | "frees">) =>
  proposalOf({
    ...given,
    target: one.claim.path,
    effect: { _tag: "Trash", paths: [one.claim.path] },
    frees: freesOf([one.own]),
  });

// Shown, never run: what the owner can do, and where.
export const reportOf = (
  given: Omit<ProposalOf, "effect" | "frees" | "guards"> & { readonly open?: string },
) =>
  proposalOf({
    ...given,
    effect: { _tag: "ReportOnly", hint: given.why, open: given.open ?? null },
    frees: { _tag: "Unknown" },
    guards: [],
  });
