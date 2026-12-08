import type { Decision, RunView, StepCategory, StepView } from "../../rpc.ts";
import { SLICE_ORDER } from "../diskModel.ts";
import { groupSteps, type Node } from "../stepTree.ts";
import type { Risk } from "./engineFields.ts";
import type { SafetyClass } from "../../rpc.ts";
import {
  type Choice,
  choicesOf,
  exclusive,
  type Moded,
  preselected,
  totalsOf as rowTotals,
  type Totals,
} from "./modesModel.ts";

export interface PreviewItem extends Moded {
  // What the selection names: a plan id in a preview, a step ref in a run.
  readonly ref: string;
  readonly kind: string;
  readonly category: StepCategory;
  readonly subject: string;
  readonly description: string;
  readonly frees: number;
  readonly dirty: boolean;
  // What the owner decided earlier, in a waiting run.
  readonly decision: Decision | null;
  // Its risk, its owner and the longer words on what it removes, what comes
  // back and what is lost.
  readonly risk: Risk;
  readonly owner: string;
  readonly details: string | null;
  // Whether it loses something for good, and whether it is due (false:
  // offered, shown only when the owner chose it).
  readonly safety: SafetyClass;
  readonly due: boolean;
}

// Only what is Safe and due is ticked in advance; a Destructive item only
// when the owner chose it (and it still waits for their confirmation).
export const defaultSelected = (item: PreviewItem) => {
  if (item.decision !== null) return item.decision === "Trash";
  if (item.safety === "Destructive" || !item.due) return false;
  return preselected(item);
};

export const initialSelection = (items: ReadonlyArray<PreviewItem>): ReadonlySet<string> =>
  exclusive(items, new Set(items.filter((item) => defaultSelected(item)).map((item) => item.ref)));

// What a driver says an unticked item needs before it goes: the owner's tick.
export const TICK_TO_REMOVE: ReadonlyArray<string> = [
  "recent leftover — tick to remove",
  "ignored by git, not a known build folder — tick to remove",
];

// The labels shown on an item, from what its driver said of it.
export const labelsOf = (item: PreviewItem): ReadonlyArray<string> =>
  TICK_TO_REMOVE.filter(
    (label) => item.description.includes(label) || (item.details?.includes(label) ?? false),
  );

const KIND_WARNINGS: Record<string, string> = {
  CleanCaches: "From an earlier version: no longer runs",
  DeleteRemoteBranch: "Deletes the branch on the remote: everyone sees it",
  PruneDocker: "Removed images download again when needed",
  DeleteSimulator: "Deletes the simulator with its data",
  CleanPackageStore: "Packages download again when a project needs them",
  UninstallRuntime: "Projects pinned to this version need it installed again",
  RemoveModel: "The model downloads again with ollama pull",
  TrashDeviceSupport: "Xcode prepares it again when such a device connects",
  TrashRepo: "Goes to the Trash without an archive",
};

export const warningsOf = (item: PreviewItem): ReadonlyArray<string> =>
  [KIND_WARNINGS[item.kind] ?? null, item.dirty ? "Uncommitted changes will be lost" : null].filter(
    (warning) => warning !== null,
  );

export type { Totals } from "./modesModel.ts";

// What the selection frees: each row once, in the mode chosen.
export const totalsOf = (
  items: ReadonlyArray<PreviewItem>,
  selected: ReadonlySet<string>,
): Totals => rowTotals(items, selected);

// Selected worktrees whose uncommitted changes would be lost: the owner
// confirms that once more before the run.
export const losingChanges = (items: ReadonlyArray<PreviewItem>, selected: ReadonlySet<string>) =>
  items.filter((item) => item.dirty && selected.has(item.ref));

// A kind as the mode switch says it: "ClearCaches" → "Clear caches".
export const kindWords = (kind: string) => {
  const words = kind.replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

// The mode switch's two words for a row with a Deeper alternative.
export const modesOf = (row: Choice<PreviewItem>) =>
  row.deeper === null
    ? null
    : { Default: kindWords(row.main.kind), Deeper: kindWords(row.deeper.kind) };

// One row of the preview: an item's Default action (or an action alone),
// with its Deeper alternative; it sits in the folder of its main subject.
export interface PreviewRow extends Choice<PreviewItem> {
  readonly ref: string;
  readonly subject: string;
  readonly frees: number;
}

export const rowsOf = (items: ReadonlyArray<PreviewItem>): ReadonlyArray<PreviewRow> =>
  choicesOf(items).map((choice) => ({
    main: choice.main,
    deeper: choice.deeper,
    ref: choice.main.ref,
    subject: choice.main.subject,
    frees: choice.main.frees,
  }));

export interface CategoryGroup {
  readonly category: StepCategory;
  readonly rows: ReadonlyArray<PreviewRow>;
  // The rows' main refs: what the category's checkbox ticks.
  readonly refs: ReadonlyArray<string>;
  readonly bytes: number;
  readonly nodes: ReadonlyArray<Node<PreviewRow>>;
}

export const groupByCategory = (
  items: ReadonlyArray<PreviewItem>,
  roots: ReadonlyArray<string>,
): ReadonlyArray<CategoryGroup> => {
  const rows = rowsOf(items);
  return SLICE_ORDER.flatMap((key) => {
    const inside = rows.filter((row) => row.main.category === key);
    if (inside.length === 0) return [];
    return [
      {
        category: key,
        rows: inside,
        refs: inside.map((row) => row.ref),
        bytes: inside.reduce((sum, row) => sum + row.frees, 0),
        nodes: groupSteps(inside, roots),
      },
    ];
  });
};

// A run's step as a preview item.
const previewItem = (step: StepView, ref: string, decision: Decision | null): PreviewItem => ({
  ref,
  kind: step.kind,
  category: step.category,
  subject: step.subject,
  description: step.description,
  frees: step.frees,
  dirty: step.dirty,
  decision,
  action: step.action,
  mode: step.mode,
  alternativeOf: step.alternativeOf,
  preselect: step.preselect,
  details: step.details,
  risk: step.risk,
  owner: step.owner,
  safety: step.safety,
  due: step.due,
});

// A waiting run's steps that still wait for a decision.
export const itemsOfRun = (run: RunView): ReadonlyArray<PreviewItem> =>
  run.steps
    .filter((step) => step.state === "Proposed" || step.state === "Approved")
    .map((step) => previewItem(step, step.ref, step.decision));
