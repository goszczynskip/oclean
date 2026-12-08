// A driver cannot opt out.
// Laws: tests/oracles/refusal.oracle.test.ts (R1), tests/oracles/medium.oracle.test.ts (M2)
import { describeMedium, type EffectKind, effectRefusal, type MediumOf } from "../domain/medium.ts";
import { type Scan, scanRefusal } from "../domain/scan.ts";
import { isAtOrUnder, tilde } from "../domain/paths.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import type { ActionProposal } from "./action.ts";
import { sameOwner } from "./claim.ts";
import { type OwnershipMap, ownerOf } from "./ownership.ts";
import { protectionReason, type Sheltered } from "./protection.ts";

// Paths the effect itself names; a tool command acts on its targets.
export const touched = (proposal: ActionProposal): ReadonlyArray<AbsolutePath> => {
  const effect = proposal.effect;
  if (effect._tag === "Trash" || effect._tag === "Evict") return effect.paths;
  return proposal.targets;
};

const targetRefusal = (
  proposal: ActionProposal,
  map: OwnershipMap,
  path: AbsolutePath,
  sheltered: Sheltered,
) => {
  const owner = ownerOf(map, path);
  if (owner?.boundary === "Sealed" && owner.owner.driver !== proposal.owner.driver) {
    return `${path} is in a cloud folder (${owner.owner.label})`;
  }
  if (owner === null || !sameOwner(owner.owner, proposal.owner)) {
    return `${path} is not owned by ${proposal.owner.label}`;
  }
  if (owner.boundary === "Exclude") return `${path} is not on this disk`;
  return protectionReason(path, sheltered);
};

// The owners of its driver a proposal takes along by naming their folders among its targets
// beyond what its effect names: a repository removed with the repositories inside it (owner
// report 2026-12-05).
const takenAlong = (proposal: ActionProposal, map: OwnershipMap, paths: ReadonlyArray<string>) =>
  proposal.targets.flatMap((target) => {
    if (paths.includes(target)) return [];
    const owner = ownerOf(map, target);
    return owner !== null && owner.path === target && owner.owner.driver === proposal.owner.driver
      ? [owner.owner]
      : [];
  });

// A claim of someone else below a path it would remove: removing the path
// would remove theirs too (a cloud folder, a mount, another app's cache), unless the proposal
// names that owner's folder among its targets, of its own driver.
const foreignInside = (
  proposal: ActionProposal,
  map: OwnershipMap,
  paths: ReadonlyArray<string>,
) => {
  const along = takenAlong(proposal, map, paths);
  return [...map.claims.values()].find(
    (claim) =>
      !sameOwner(claim.owner, proposal.owner) &&
      !along.some((owner) => sameOwner(owner, claim.owner)) &&
      paths.some((path) => claim.path !== path && isAtOrUnder(claim.path, path)),
  );
};

// What a report-only proposal names must be its owner's; it runs nothing, so
// no protection or boundary stands in its way.
const reportRefusal = (proposal: ActionProposal, map: OwnershipMap) => {
  const stranger = proposal.targets.find((path) => {
    const owner = ownerOf(map, path);
    return owner === null || !sameOwner(owner.owner, proposal.owner);
  });
  return stranger === undefined ? null : `${stranger} is not owned by ${proposal.owner.label}`;
};

// Where each path is and what each driver scans this run (system/Places.ts).
export interface Where {
  readonly mediumOf: MediumOf;
  // Null for a driver not active.
  readonly scanOf: (driver: string) => Scan | null;
}

// Law M2: every path it names is in a place its driver scans (a medium it chose, or a mount it
// named, within what it supports), and on a medium its effect may act on (a Trash, deleted outright
// or not, needs the same kind of disk: engine/disposal.ts).
const mediumRefusal = (proposal: ActionProposal, sheltered: Sheltered, where: Where) => {
  const scan = where.scanOf(proposal.owner.driver);
  const effect: EffectKind = proposal.effect._tag;
  for (const path of new Set([...proposal.targets, ...touched(proposal)])) {
    const at = where.mediumOf(path);
    const outside =
      scan === null
        ? `${tilde(path, sheltered.home)} is on ${describeMedium(at)}, where ${proposal.owner.label} does not work`
        : scanRefusal(scan, where.mediumOf, path, sheltered.home);
    if (outside !== null) return outside;
    const why = effectRefusal(effect, path, at, sheltered.home);
    if (why !== null) return why;
  }
  return null;
};

// Why the engine refuses the proposal; null when it may be offered.
export const refusal = (
  proposal: ActionProposal,
  map: OwnershipMap,
  sheltered: Sheltered,
  where: Where,
): string | null => {
  const medium = mediumRefusal(proposal, sheltered, where);
  if (medium !== null) return medium;
  if (proposal.effect._tag === "ReportOnly") return reportRefusal(proposal, map);
  const paths = touched(proposal);
  if (!paths.every((path) => proposal.targets.some((target) => isAtOrUnder(path, target)))) {
    return "the effect reaches beyond the targets";
  }
  for (const path of paths) {
    const why = targetRefusal(proposal, map, path, sheltered);
    if (why !== null) return why;
  }
  if (proposal.effect._tag !== "Trash" && proposal.effect._tag !== "Evict") return null;
  const other = foreignInside(proposal, map, paths);
  return other === undefined ? null : `it holds ${other.path}, which ${other.owner.label} owns`;
};
