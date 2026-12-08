// The oracles' own reading of what a run keeps of chosen actions, written from
// the owner's decisions, not from production: a whole
// removal takes every action on a node below its own on this disk (never past
// a branch on its remote), and the owner's own removal takes what sits at no
// node. Also the two ways of one item, and an owner's own removal.
import { OWNER_REMOVALS, type SpecAction, type SpecOwner } from "./owners.ts";

export const runnable = (owner: SpecOwner) => owner.actions.filter((one) => !one.reportOnly);

export const removalOf = (owner: SpecOwner): SpecAction | undefined =>
  runnable(owner).find((one) => OWNER_REMOVALS.has(one.kind));

// The node and every node above it, nearest first.
const pathOf = (owner: SpecOwner, id: string): ReadonlyArray<string> => {
  const path: Array<string> = [];
  for (let at: string | null = id; at !== null && !path.includes(at);) {
    path.push(at);
    at = owner.nodes.find((one) => one.id === at)?.parent ?? null;
  }
  return path;
};

const onRemote = (owner: SpecOwner, path: ReadonlyArray<string>) =>
  path.some((id) => owner.nodes.find((one) => one.id === id)?.facts._tag === "RemoteBranch");

// The actions that take this one when chosen with it.
export const takersOf = (owner: SpecOwner, action: SpecAction): ReadonlySet<string> => {
  const takers = new Set<string>();
  if (action.node !== null) {
    const path = pathOf(owner, action.node);
    const above = onRemote(owner, path) ? [] : path.slice(1);
    for (const one of runnable(owner)) {
      if (one.whole && one.node !== null && above.includes(one.node)) takers.add(one.id);
    }
  }
  const removal = removalOf(owner);
  if (action.node === null && removal !== undefined && removal.id !== action.id) {
    takers.add(removal.id);
  }
  return takers;
};

// What a run keeps of a choice: what nothing chosen with it takes.
export const settle = (owner: SpecOwner, chosen: ReadonlySet<string>): ReadonlySet<string> =>
  new Set(
    runnable(owner)
      .filter((one) => chosen.has(one.id))
      .filter((one) => ![...takersOf(owner, one)].some((id) => chosen.has(id)))
      .map((one) => one.id),
  );

// What a choice frees, each byte once, and whether that is all of it.
export const freesOf = (owner: SpecOwner, chosen: ReadonlySet<string>) => {
  const kept = runnable(owner).filter((one) => settle(owner, chosen).has(one.id));
  return {
    bytes: kept.reduce((total, one) => total + (one.frees ?? 0), 0),
    known: kept.every((one) => one.frees !== null),
  };
};

// The other way of the same item, both ways.
export const partnersOf = (owner: SpecOwner, id: string): ReadonlySet<string> => {
  const all = runnable(owner);
  const ids = new Set(all.map((one) => one.id));
  const self = all.find((one) => one.id === id);
  const base = self?.alternativeOf ?? null;
  const deeper = all.filter((one) => one.alternativeOf === id).map((one) => one.id);
  return new Set([...(base !== null && ids.has(base) ? [base] : []), ...deeper]);
};
