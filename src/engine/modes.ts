// Laws: tests/oracles/stops.oracle.test.ts (L6: a Deeper action replaces its Default in a stop),
// tests/oracles/machine.oracle.test.ts (M2)
import { overlaps } from "../domain/paths.ts";
import { type ActionProposal, isDue, type Risk, safetyOf } from "./action.ts";
import { sameOwner } from "./claim.ts";

export const modeOf = (proposal: ActionProposal) => proposal.mode ?? "Default";

const regenerable = new Set(["Rebuilt", "Redownloaded"]);

// Whether it is a light pick (`preselect`): what the generic stop rule puts in
// the Safe stop (stopRules.ts), and what the asks box offers to clean of a
// waiting run (gui/disk/askModel.ts). The Disk panel picks nothing in advance.
// Never for Deeper; else as the driver said; else a low-risk action of what
// comes back, or a chore.
export const preselectOf = (proposal: ActionProposal): boolean => {
  if (modeOf(proposal) === "Deeper") return false;
  if (asked(proposal)) return false;
  if (proposal.preselect !== undefined) return proposal.preselect;
  if (proposal.consent === "Automatic") return true;
  return proposal.risk === "Low" && regenerable.has(proposal.regenerates);
};

const riskRank: ReadonlyArray<Risk> = ["Low", "Medium", "High", "External"];
const higher = (a: Risk, b: Risk) => (riskRank.indexOf(a) >= riskRank.indexOf(b) ? a : b);

const targetsOverlap = (a: ActionProposal, b: ActionProposal) =>
  a.targets.some((one) => b.targets.some((other) => overlaps(one, other)));

// Why a Deeper proposal may not stand beside the others; null when it may.
const deeperRefusal = (proposal: ActionProposal, all: ReadonlyArray<ActionProposal>) => {
  const target = proposal.alternativeOf ?? null;
  if (target === null) return "a Deeper action must name the Default action it replaces";
  const base = all.find((one) => one.id === target);
  if (base === undefined || modeOf(base) !== "Default")
    return `its Default action ${target} is not offered`;
  if (!sameOwner(base.owner, proposal.owner) || !targetsOverlap(base, proposal)) {
    return `it does not replace ${target}: another owner or other targets`;
  }
  return null;
};

// What only the owner may start: what loses something for good, and what is
// offered but not due.
const asked = (proposal: ActionProposal) =>
  safetyOf(proposal) === "Destructive" || !isDue(proposal);

// Never automatic, never a light pick, when only the owner may start it.
const consented = (proposal: ActionProposal): ActionProposal =>
  asked(proposal) ? { ...proposal, consent: "Required", preselect: false } : proposal;

export interface Moded {
  readonly proposals: ReadonlyArray<ActionProposal>;
  readonly refused: ReadonlyArray<{ readonly proposal: ActionProposal; readonly reason: string }>;
}

// The proposals with the rules applied: Deeper ones checked, their risk
// raised to their Default's, never a light pick.
export const withModes = (given: ReadonlyArray<ActionProposal>): Moded => {
  const all = given;
  const refused: Array<{ readonly proposal: ActionProposal; readonly reason: string }> = [];
  const proposals = all.flatMap((proposal): ReadonlyArray<ActionProposal> => {
    if (modeOf(proposal) === "Default") {
      if ((proposal.alternativeOf ?? null) === null) return [consented(proposal)];
      refused.push({ proposal, reason: "only a Deeper action replaces another" });
      return [];
    }
    const reason = deeperRefusal(proposal, all);
    if (reason !== null) {
      refused.push({ proposal, reason });
      return [];
    }
    const base = all.find((one) => one.id === proposal.alternativeOf);
    const risk = base === undefined ? proposal.risk : higher(proposal.risk, base.risk);
    return [consented({ ...proposal, risk, preselect: false })];
  });
  return { proposals, refused };
};

// The pairs of a selection that are alternatives of each other (a Deeper
// action and the Default it replaces): the owner may choose one, not both.
export const exclusiveChoice = <A>(
  chosen: ReadonlyArray<{ readonly item: A; readonly proposal: ActionProposal }>,
): ReadonlyArray<readonly [A, A]> =>
  chosen.flatMap((deeper) => {
    if (modeOf(deeper.proposal) !== "Deeper") return [];
    const base = chosen.find((one) => one.proposal.id === deeper.proposal.alternativeOf);
    return base === undefined ? [] : [[base.item, deeper.item] as const];
  });
