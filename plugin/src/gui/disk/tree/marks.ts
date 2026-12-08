import type { BranchLocation, PrState, PullRequest } from "../contract.ts";
import { riskWords } from "./leaf.ts";
import type { Group, Leaf, Risk } from "./types.ts";
import { wholeOf } from "./types.ts";

export interface PrMark {
  readonly text: string;
  readonly state: PrState;
  readonly title: string;
}

const PR_WORDS: Record<PrState, string> = {
  open: "open",
  merged: "merged",
  closed: "closed without merging",
  draft: "draft",
};

export const prMarkOf = (pr: PullRequest | null): PrMark | null => {
  if (pr === null) return null;
  return {
    text: `#${pr.number}`,
    state: pr.state,
    title: `Pull request #${pr.number} · ${PR_WORDS[pr.state]}`,
  };
};

const WHERE: Record<BranchLocation, string> = {
  local: "local",
  remote: "origin",
  both: "local + origin",
};

export const whereOf = (location: BranchLocation | null) =>
  location === null ? null : WHERE[location];

export type RiskTone = "caution" | "danger";

export interface RiskMark {
  readonly tone: RiskTone;
  readonly title: string;
}

export const riskMarkOf = (risk: Risk, destructive: boolean, why = ""): RiskMark | null => {
  const red = destructive || risk === "High";
  const orange = risk === "Medium" || risk === "External";
  if (!red && !orange) return null;
  const words = riskWords(risk, destructive);
  return { tone: red ? "danger" : "caution", title: why === "" ? words : `${words} · ${why}` };
};

// A leaf's own risk; a worktree's is its removal's (uncommitted files lost).
export const nodeRiskOf = (node: Leaf | Group): RiskMark | null => {
  if (node._tag === "Leaf") return riskMarkOf(node.risk, node.destructive);
  const whole = wholeOf(node);
  if (node.role !== "Worktree" || whole === null) return null;
  const lost = node.dirty > 0 ? `${node.dirty} uncommitted files are lost if it is removed` : "";
  return riskMarkOf(whole.risk, whole.destructive, lost);
};
