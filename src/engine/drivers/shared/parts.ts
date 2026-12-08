import { basename } from "node:path";
import { Effect } from "effect";
import { isAtOrUnder } from "../../../domain/paths.ts";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim } from "../../claim.ts";
import type { DriverEnv, DriverError, OwnedView, OwnerGraph, SurveyContext } from "../../driver.ts";
import type { NodeAt, OwnerNode } from "../../graph.ts";
import { NodeId } from "../../ids.ts";

const partId = (path: AbsolutePath) => NodeId.make(`part:${path}`);

// The claims as nodes of their owner's graph.
export const partClaims = (claims: ReadonlyArray<Claim>): ReadonlyArray<Claim> =>
  claims.map((claim) => ({ ...claim, node: partId(claim.path) }));

interface Part {
  readonly path: AbsolutePath;
  readonly label: string;
  readonly kind: string;
}

// What removes a node whole: everything else acts inside it.
const REMOVING = new Set(["Trash", "ToolCommand"]);

// The deepest part holding `path`, but `path` itself.
const holderOf = (parts: ReadonlyArray<Part>, path: AbsolutePath) =>
  parts
    .filter((part) => part.path !== path && isAtOrUnder(path, part.path))
    .reduce<Part | null>(
      (deepest, part) =>
        deepest === null || part.path.length > deepest.path.length ? part : deepest,
      null,
    );

const claimedParts = (owned: OwnedView): ReadonlyArray<Part> =>
  owned.claims
    .filter((one) => one.claim.node !== undefined)
    .map((one) => ({
      path: one.claim.path,
      label: basename(one.claim.path),
      kind: one.claim.facet ?? "Part",
    }));

// A single target no part is at becomes one, labelled as its driver says.
const targetParts = (
  known: ReadonlyArray<Part>,
  proposals: ReadonlyArray<ActionProposal>,
  labelOf: (proposal: ActionProposal) => string | null,
): ReadonlyArray<Part> => {
  const at = new Set(known.map((part) => part.path as string));
  const made = new Map<string, Part>();
  for (const proposal of proposals) {
    const [target] = proposal.targets;
    if (proposal.targets.length !== 1 || at.has(target) || made.has(target)) continue;
    made.set(target, { path: target, label: labelOf(proposal) ?? basename(target), kind: "Item" });
  }
  return [...made.values()];
};

const nodeOf = (parts: ReadonlyArray<Part>, part: Part): OwnerNode => {
  const holder = holderOf(parts, part.path);
  return {
    id: partId(part.path),
    parent: holder === null ? null : { _tag: "Node", id: partId(holder.path) },
    label: part.label,
    facts: { _tag: "Part", kind: part.kind },
  };
};

const placeOf = (parts: ReadonlyArray<Part>, proposal: ActionProposal): NodeAt | null => {
  const [target] = proposal.targets;
  const exact = proposal.targets.length === 1 && parts.some((part) => part.path === target);
  if (exact) return { id: partId(target), whole: REMOVING.has(proposal.effect._tag) };
  const holder = holderOf(parts, target);
  return holder === null ? null : { id: partId(holder.path), whole: false };
};

const partsOf = (
  owned: OwnedView,
  proposals: ReadonlyArray<ActionProposal>,
  labelOf: (proposal: ActionProposal) => string | null = () => null,
): OwnerGraph => {
  const claimed = claimedParts(owned);
  const parts = [...claimed, ...targetParts(claimed, proposals, labelOf)];
  const placed = proposals.map((proposal) => {
    const at = proposal.node ?? placeOf(parts, proposal);
    return at === null ? proposal : { ...proposal, node: at };
  });
  return { nodes: parts.map((part) => nodeOf(parts, part)), proposals: placed };
};

// A driver's `graph` from its `propose`: the same proposals, placed.
export const partsGraph =
  (
    propose: (
      owned: OwnedView,
      context: SurveyContext,
    ) => Effect.Effect<ReadonlyArray<ActionProposal>, DriverError, DriverEnv>,
    labelOf?: (proposal: ActionProposal) => string | null,
  ) =>
  (owned: OwnedView, context: SurveyContext) =>
    Effect.map(propose(owned, context), (proposals) => partsOf(owned, proposals, labelOf));
