import type { ItemAction } from "../../../rpc.ts";
import type { BranchMark, Leaf, TipRows } from "./types.ts";

const RISK_WORDS: Record<ItemAction["risk"], string> = {
  Low: "",
  Medium: "Medium risk",
  High: "High risk",
  External: "Acts outside this Mac",
};

export const isDestructive = (action: ItemAction) => action.safety === "Destructive";

// The risk in words: its level, and that it removes for good.
export const riskWords = (risk: ItemAction["risk"], destructive: boolean): string =>
  [RISK_WORDS[risk], destructive ? "Destructive: removes for good, asks to confirm" : ""]
    .filter((one) => one !== "")
    .join(" · ");

export const tipRows = (
  rows: ReadonlyArray<readonly [string, string | null | undefined]>,
): TipRows =>
  rows.flatMap(([label, value]) =>
    value === null || value === undefined || value === "" ? [] : [[label, value] as const],
  );

export const actionTip = (action: ItemAction, owner: string): TipRows =>
  tipRows([
    ["Owner", owner],
    ["Action", action.label],
    ["What happens", action.details],
    ["How to get it back", action.regenerates],
    ["Why offered", action.why],
    ["Risk", riskWords(action.risk, isDestructive(action))],
    ["When", action.due ? null : "Offered, not due: never ticked for you"],
  ]);

export interface LeafOptions {
  readonly owner: string;
  readonly takenBy: ReadonlyArray<string>;
  readonly partners?: ReadonlyArray<string>;
  // The row's words: the node's name when the action is all a node has.
  readonly label?: string;
  readonly branch?: BranchMark | null;
  // It rides with the owner's stops: no row of its own.
  readonly rides?: boolean;
}

export const leafOf = (action: ItemAction, options: LeafOptions): Leaf => ({
  _tag: "Leaf",
  id: action.id,
  label: options.label ?? action.label,
  frees: action.frees ?? 0,
  known: action.frees !== null,
  risk: action.risk,
  destructive: isDestructive(action),
  whole: action.node?.whole === true,
  rides: options.rides === true,
  takenBy: options.takenBy,
  node: action.node?.id ?? null,
  partners: options.partners ?? [],
  deeper: action.mode === "Deeper",
  branch: options.branch ?? null,
  tip: actionTip(action, options.owner),
  stopIds: [],
});
