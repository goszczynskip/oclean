// Two proposals of one owner whose targets overlap are alternatives: together they free the larger,
// never the sum. In a graph an action overlaps another only when it removes the other's node whole.
// Laws: tests/oracles/stops.oracle.test.ts (L5), tests/oracles/selection.oracle.test.ts (L2)
import { overlaps } from "../domain/paths.ts";
import { sameOwner } from "./claim.ts";
import { type ActionProposal, knownBytes } from "./action.ts";
import { type OwnerNode, subsumersOf } from "./graph.ts";

const touching = (a: ActionProposal, b: ActionProposal) =>
  a.targets.some((one) => b.targets.some((other) => overlaps(one, other)));

type Subsumed = ReadonlyMap<string, ReadonlyArray<string>>;

// Two actions placed in the graph overlap when one removes the other's node
// whole (or the two act on one node); otherwise by their targets.
const sameBytes = (a: ActionProposal, b: ActionProposal, subsumed: Subsumed) => {
  if (a.node === undefined || b.node === undefined) return touching(a, b);
  if (a.node.id === b.node.id) return a.node.whole || b.node.whole;
  return (subsumed.get(a.id) ?? []).includes(b.id) || (subsumed.get(b.id) ?? []).includes(a.id);
};

// Alternatives: of one owner with overlapping targets, or a Deeper action and
// the Default it replaces (modes.ts).
const overlap = (a: ActionProposal, b: ActionProposal, subsumed: Subsumed) =>
  a.alternativeOf === b.id ||
  b.alternativeOf === a.id ||
  (sameOwner(a.owner, b.owner) && sameBytes(a, b, subsumed));

// The proposals in groups of alternatives: each group is connected by
// overlapping targets of one owner.
export const alternatives = (
  proposals: ReadonlyArray<ActionProposal>,
  nodes: ReadonlyArray<OwnerNode> = [],
): ReadonlyArray<ReadonlyArray<ActionProposal>> => {
  const subsumed = subsumersOf(proposals, nodes);
  const groups: Array<Array<ActionProposal>> = [];
  for (const proposal of proposals) {
    const joined = groups.filter((group) =>
      group.some((other) => overlap(proposal, other, subsumed)),
    );
    const merged = [proposal, ...joined.flat()];
    for (const group of joined) groups.splice(groups.indexOf(group), 1);
    groups.push(merged);
  }
  return groups;
};

// What the proposals free together: the larger of each group of alternatives.
export const reclaimable = (
  proposals: ReadonlyArray<ActionProposal>,
  nodes: ReadonlyArray<OwnerNode> = [],
): number =>
  alternatives(proposals, nodes).reduce(
    (total, group) => total + Math.max(0, ...group.map((one) => knownBytes(one.frees))),
    0,
  );
