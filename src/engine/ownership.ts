// Laws: tests/oracles/ownership.oracle.test.ts (O1–O5)
import { dirname } from "node:path";
import { Match } from "effect";
import type { AbsolutePath } from "../domain/primitives.ts";
import { type Claim, ownerId, type Strength, strengths } from "./claim.ts";
import type { DriverId } from "./ids.ts";
import type { Sized } from "./walker.ts";

// Equally strong claims of different owners on one path. `decided` is the
// driver the owner chose for it; null until they choose.
export interface Conflict {
  readonly path: AbsolutePath;
  readonly candidates: readonly [Claim, Claim, ...Array<Claim>];
  readonly decided: DriverId | null;
}

// The owner's choice of driver per contested path (config.json `ownership`).
export type OwnershipDecisions = ReadonlyMap<AbsolutePath, DriverId>;

export interface OwnershipMap {
  // The winning claim of each claimed path.
  readonly claims: ReadonlyMap<AbsolutePath, Claim>;
  // The nearest claimed ancestor of each winning claim; null at the top.
  readonly parents: ReadonlyMap<AbsolutePath, AbsolutePath | null>;
  readonly conflicts: ReadonlyArray<Conflict>;
}

const rank = (strength: Strength) => strengths.indexOf(strength);

const ancestors = (path: AbsolutePath): ReadonlyArray<AbsolutePath> => {
  const found: Array<AbsolutePath> = [];
  let at = path;
  while (at !== "/") {
    at = dirname(at) as AbsolutePath;
    found.push(at);
  }
  return found;
};

// An owner that claims a path both Sealed and not seals it, whichever claim came first or won on
// strength: when unsure, keep others out. An Exclude claim stays one.
const sealedIfAny = (kept: Claim, sameRoute: ReadonlyArray<Claim>): Claim =>
  kept.boundary === null &&
  sameRoute.some(
    (claim) => claim.boundary === "Sealed" && ownerId(claim.owner) === ownerId(kept.owner),
  )
    ? { ...kept, boundary: "Sealed" }
    : kept;

// The winner among claims on one path: the strongest, unless equally strong
// claims of other owners tie with it; a tie is the owner's to decide.
const pickOne = (
  sameRoute: ReadonlyArray<Claim>,
  decisions: OwnershipDecisions,
): { readonly kept: Claim | null; readonly conflict: Conflict | null } => {
  const sorted = sameRoute.toSorted((a, b) => rank(a.strength) - rank(b.strength));
  const [first, ...rest] = sorted as [Claim, ...Array<Claim>];
  const tied = rest.filter(
    (other) => other.strength === first.strength && ownerId(other.owner) !== ownerId(first.owner),
  );
  // Each other owner once (one owner may claim a path twice).
  const [second, ...more] = new Map(tied.map((claim) => [ownerId(claim.owner), claim])).values();
  if (second === undefined) return { kept: sealedIfAny(first, sameRoute), conflict: null };
  const candidates = [first, second, ...more] as const;
  const choice = decisions.get(first.path);
  const kept = candidates.find((claim) => claim.owner.driver === choice) ?? null;
  return {
    kept: kept === null ? null : sealedIfAny(kept, sameRoute),
    conflict: { path: first.path, candidates, decided: kept?.owner.driver ?? null },
  };
};

// Whether `claim` stands inside a boundary of the claims accepted so far:
// any Exclude claim, another driver's Sealed one.
const insideBoundary = (claim: Claim, accepted: ReadonlyMap<AbsolutePath, Claim>): boolean =>
  ancestors(claim.path).some((above) => {
    const outer = accepted.get(above);
    return (
      outer !== undefined &&
      (outer.boundary === "Exclude" ||
        (outer.boundary === "Sealed" && outer.owner.driver !== claim.owner.driver))
    );
  });

// How many folders down a path is (the root counts as a top folder's: no
// claim is of the root itself).
const depth = (path: AbsolutePath) => path.split("/").length;

const nearestClaimed = (path: AbsolutePath, accepted: ReadonlyMap<AbsolutePath, Claim>) =>
  ancestors(path).find((above) => accepted.has(above)) ?? null;

// `precedence` orders the claims of one path that do not tie (the registry's
// order, so a report lists them alike every time).
export const resolveOwnership = (
  claims: ReadonlyArray<Claim>,
  precedence: ReadonlyArray<DriverId>,
  decisions: OwnershipDecisions = new Map(),
): OwnershipMap => {
  const order = (claim: Claim) => {
    const at = precedence.indexOf(claim.owner.driver);
    return at === -1 ? precedence.length : at;
  };
  const byPath = Map.groupBy(
    claims.toSorted((a, b) => order(a) - order(b)),
    (claim) => claim.path,
  );
  const picked = [...byPath.values()].map((sameRoute) => pickOne(sameRoute, decisions));
  const accepted = new Map<AbsolutePath, Claim>();
  const parents = new Map<AbsolutePath, AbsolutePath | null>();
  // Outer claims first, so a boundary is known before anything inside it.
  const kept = picked.flatMap((one) => (one.kept === null ? [] : [one.kept]));
  for (const claim of kept.toSorted((a, b) => depth(a.path) - depth(b.path))) {
    if (insideBoundary(claim, accepted)) continue;
    accepted.set(claim.path, claim);
    parents.set(claim.path, nearestClaimed(claim.path, accepted));
  }
  const conflicts = picked.flatMap((one) => (one.conflict === null ? [] : [one.conflict]));
  return { claims: accepted, parents, conflicts };
};

// The claim that owns `path`: the deepest claim at or above it.
export const ownerOf = (map: OwnershipMap, path: AbsolutePath): Claim | null =>
  map.claims.get(path) ??
  ancestors(path)
    .map((above) => map.claims.get(above))
    .find(Boolean) ??
  null;

// Bytes counted for a claim or an owner. `complete` is false when some size
// was a lower bound; `unreadable` lists what could not be sized at all.
export interface Tally {
  readonly bytes: number;
  readonly complete: boolean;
  readonly unreadable: ReadonlyArray<AbsolutePath>;
}

export const emptyTally: Tally = { bytes: 0, complete: true, unreadable: [] };

export const addTallies = (a: Tally, b: Tally): Tally => ({
  bytes: a.bytes + b.bytes,
  complete: a.complete && b.complete,
  unreadable: [...a.unreadable, ...b.unreadable],
});

const tallyOf = (path: AbsolutePath, sized: Sized | undefined): Tally => {
  if (sized === undefined) return { bytes: 0, complete: false, unreadable: [path] };
  return Match.valueTags(sized, {
    Measured: ({ bytes, complete }): Tally => ({ bytes, complete, unreadable: [] }),
    Unreadable: (): Tally => ({ bytes: 0, complete: false, unreadable: [path] }),
    OtherDevice: () => emptyTally,
    Missing: () => emptyTally,
    NotSized: (): Tally => ({ bytes: 0, complete: false, unreadable: [] }),
  });
};

// Each winning claim's own bytes: its size less its children's.
export const ownTallies = (
  map: OwnershipMap,
  sizes: ReadonlyMap<AbsolutePath, Sized>,
): ReadonlyMap<AbsolutePath, Tally> => {
  const held = new Map<AbsolutePath, number>();
  for (const [path, claim] of map.claims) {
    const parent = map.parents.get(path) ?? null;
    if (parent === null || claim.boundary === "Exclude") continue;
    held.set(parent, (held.get(parent) ?? 0) + tallyOf(path, sizes.get(path)).bytes);
  }
  const own = new Map<AbsolutePath, Tally>();
  for (const [path, claim] of map.claims) {
    const whole = claim.boundary === "Exclude" ? emptyTally : tallyOf(path, sizes.get(path));
    own.set(path, { ...whole, bytes: Math.max(0, whole.bytes - (held.get(path) ?? 0)) });
  }
  return own;
};

// Every owner's bytes, by `ownerId`.
export const ownerTallies = (
  map: OwnershipMap,
  own: ReadonlyMap<AbsolutePath, Tally>,
): ReadonlyMap<string, Tally> => {
  const totals = new Map<string, Tally>();
  for (const [path, claim] of map.claims) {
    const key = ownerId(claim.owner);
    totals.set(key, addTallies(totals.get(key) ?? emptyTally, own.get(path) ?? emptyTally));
  }
  return totals;
};
