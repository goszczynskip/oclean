import { isStrictlyUnder } from "../../../domain/paths.ts";
import { Bytes } from "../../../domain/primitives.ts";
import { actionId, type ActionProposal, type Frees } from "../../action.ts";
import type { OwnedView } from "../../driver.ts";
import type { ActionKind } from "../../ids.ts";
import { addTallies, emptyTally } from "../../ownership.ts";
import { Notice } from "./facts.ts";

export type Held = OwnedView["claims"][number];

export const freesOf = (held: ReadonlyArray<Held>): Frees => {
  const total = held.reduce((sum, one) => addTallies(sum, one.own), emptyTally);
  return total.complete ? { _tag: "Known", bytes: Bytes.make(total.bytes) } : { _tag: "Unknown" };
};

// The paths no other held path contains.
export const outermost = (held: ReadonlyArray<Held>) => {
  const all = [...new Set(held.map((one) => one.claim.path))];
  return all.filter((path) => !all.some((other) => isStrictlyUnder(path, other)));
};

type ProposalFields = Pick<ActionProposal, "risk" | "regenerates" | "facts" | "guards" | "why"> &
  Pick<ActionProposal, "preselect" | "details">;

export const trashProposal = (
  owned: OwnedView,
  kind: ActionKind,
  held: ReadonlyArray<Held>,
  fields: ProposalFields,
): ActionProposal | null => {
  const [first, ...others] = outermost(held);
  if (first === undefined) return null;
  const paths = [first, ...others] as const;
  return {
    id: actionId(owned.owner, kind, first),
    owner: owned.owner,
    kind,
    targets: paths,
    effect: { _tag: "Trash", paths },
    frees: freesOf(held),
    consent: "Required",
    ...fields,
    guards: [{ _tag: "NotProtected", paths }, ...fields.guards],
  };
};

// What the owner can do elsewhere, or why nothing is offered: never a step.
export const notice = (
  owned: OwnedView,
  why: string,
  open: string | null = null,
): ActionProposal | null => {
  const [first] = outermost(owned.claims);
  if (first === undefined) return null;
  return {
    id: actionId(owned.owner, Notice, first),
    owner: owned.owner,
    kind: Notice,
    targets: [first],
    effect: { _tag: "ReportOnly", hint: why, open },
    risk: "Low",
    regenerates: "Unknown",
    frees: { _tag: "Unknown" },
    facts: { reason: why },
    guards: [],
    consent: "Required",
    why,
  };
};
