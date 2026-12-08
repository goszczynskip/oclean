// Owner decision: from an incomplete app inventory a leftover is only reported (an app on a root
// that could not be read would look uninstalled); an unknown last change ⇒ report only.
import type { EpochSeconds } from "../domain/primitives.ts";
import type { ActionProposal } from "./action.ts";

export const LEFTOVER_IDLE_DAYS = 30;
const DAY = 86_400;

export type LeftoverStanding = "Idle" | "Recent" | "ReportOnly";

export const leftoverStanding = (
  inventoryComplete: boolean,
  lastChange: EpochSeconds | null,
  now: EpochSeconds,
): LeftoverStanding => {
  if (!inventoryComplete || lastChange === null) return "ReportOnly";
  return now - lastChange >= LEFTOVER_IDLE_DAYS * DAY ? "Idle" : "Recent";
};

export const RECENT_LEFTOVER = "recent leftover — tick to remove";

const reportOnly = (proposal: ActionProposal, inventoryComplete: boolean): ActionProposal => ({
  ...proposal,
  effect: {
    _tag: "ReportOnly",
    hint: inventoryComplete
      ? "Could not tell when it last changed, so it is kept."
      : "Some app folders could not be read, so it may belong to an installed app.",
    open: proposal.targets[0],
  },
  frees: { _tag: "Unknown" },
});

// The leftover proposal as its standing allows: offered, offered unticked,
// or only reported.
export const asLeftover = (
  proposal: ActionProposal,
  inventoryComplete: boolean,
  lastChange: EpochSeconds | null,
  now: EpochSeconds,
): ActionProposal =>
  withStanding(proposal, leftoverStanding(inventoryComplete, lastChange, now), inventoryComplete);

// The same, for a driver that tells the standing another way (a bounded
// `find` for anything changed in the last LEFTOVER_IDLE_DAYS days).
export const withStanding = (
  proposal: ActionProposal,
  standing: LeftoverStanding,
  inventoryComplete: boolean,
): ActionProposal => {
  if (standing === "ReportOnly") return reportOnly(proposal, inventoryComplete);
  if (standing === "Idle") return proposal;
  return {
    ...proposal,
    risk: "High",
    consent: "Required",
    preselect: false,
    why: `${RECENT_LEFTOVER}: ${proposal.why}`,
  };
};
