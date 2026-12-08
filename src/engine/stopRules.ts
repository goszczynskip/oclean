// Levels: Safe (comes back without loss), Deeper (more of the same owner), Whole (the owner removed
// whole, with what goes with it), null (the owner's own pick only, never in a stop). A driver without
// levels of its own: a light pick is Safe, any other action Deeper.
// Laws: tests/oracles/stops.oracle.test.ts (L6)
import type { SafetyClass } from "../domain/safety.ts";
import type { Mode } from "./action.ts";
import type { NodeAt } from "./graph.ts";
import { WITHHELD } from "./withheld.ts";

export type Level = "Safe" | "Deeper" | "Whole";

// What a driver's table says of an action: a level, none, or "the generic
// rule decides".
type Said = Level | null | "Generic";

// What the stops read of an action: a proposal and a measured action both
// give it (stops.ts stopActionOf, measuredStopAction).
export interface StopAction {
  readonly id: string;
  readonly kind: string;
  readonly mode: Mode;
  readonly alternativeOf: string | null;
  // As derived when it was proposed (modes.ts preselectOf).
  readonly preselect: boolean;
  readonly safety: SafetyClass;
  readonly reportOnly: boolean;
  // Null when only the tool knows.
  readonly frees: number | null;
  readonly node: NodeAt | null;
  readonly due: boolean;
  // A report-only action's words (why nothing is done); null for any other.
  readonly hint: string | null;
}

export interface StopRules {
  readonly labels: { readonly Safe: string; readonly Deeper: string };
  // The action's level; "Generic" falls back to the generic rule.
  readonly level?: (action: StopAction, all: ReadonlyArray<StopAction>) => Said;
  // The node kinds that carry stops of their own (a worktree: Safe | Remove
  // worktree).
  readonly nodeKinds?: ReadonlySet<string>;
  // The kinds that remove the owner (`owner`), or a node with stops, whole;
  // and how the stop that takes one is called.
  readonly removals?: Readonly<Record<string, Removal>>;
}

interface Removal {
  readonly label: string;
  readonly owner?: true;
  // The report-only kinds its driver proposes instead when it withholds this
  // removal, their hint the reason (engine/withheld.ts): the stop is shown,
  // blocked, with why.
  readonly withheld?: ReadonlyArray<string>;
}

// Whether an action removes its owner whole (an app's uninstall, a VM's
// deletion), by the rules of its driver.
export const removesOwner = (rules: StopRules, kind: string): boolean =>
  rules.removals?.[kind]?.owner === true;

// The owner removal a report-only kind stands for, withheld; null for a kind
// that withholds none.
export const withheldRemoval = (rules: StopRules, kind: string): string | null =>
  Object.entries(rules.removals ?? {}).find(
    ([, removal]) => removal.owner === true && removal.withheld?.includes(kind) === true,
  )?.[0] ?? null;

// How the stop that takes a removal is called.
export const removalLabel = (rules: StopRules, kind: string): string =>
  rules.removals?.[kind]?.label ?? "Remove";

const genericLevel = (rules: StopRules, action: StopAction): Level => {
  if (removesOwner(rules, action.kind)) return "Whole";
  return action.preselect ? "Safe" : "Deeper";
};

const byKind =
  (levels: Readonly<Record<string, Level | null>>) =>
  (action: StopAction): Said =>
    action.kind in levels ? (levels[action.kind] ?? null) : "Generic";

export const appStops: StopRules = {
  labels: { Safe: "Safe", Deeper: "Deeper" },
  level: byKind({
    ClearCaches: "Safe",
    ClearOfflineCaches: "Deeper",
    RemoveOldVersions: "Deeper",
    ResetApp: null,
  }),
  removals: {
    Uninstall: { label: "Delete app", owner: true, withheld: [WITHHELD.apps] },
    RemoveLeftovers: { label: "Remove leftovers", owner: true },
  },
};

// Due: idle long enough, or its pull request merged. Safe takes only old repositories' layers
// (owner report 2026-12-05: "Safe was supposed to remove builds only in old repos, not ones in
// use"); an active one's are the owner's own pick, in no stop.
const reposLevel = (action: StopAction): Said => {
  switch (action.kind) {
    case "PruneWorktrees":
      return "Safe";
    case "RemoveArtifacts":
    case "RemoveDependencies":
    case "GitGc":
      return action.due ? "Safe" : null;
    case "RemoveWorktree":
    case "DeleteLocalBranch":
    case "DeleteRemoteBranch":
      return action.due ? "Deeper" : null;
    case "Archive":
      return "Whole";
    case "TrashIgnored":
      return null;
    default:
      return "Generic";
  }
};

export const repoStops: StopRules = {
  labels: { Safe: "Safe", Deeper: "Merged & idle" },
  level: reposLevel,
  nodeKinds: new Set(["Worktree"]),
  removals: {
    TrashRepo: { label: "Remove repo", owner: true, withheld: [WITHHELD.repos] },
    TrashOriginal: { label: "Remove repo", owner: true },
    RemoveWorktree: { label: "Remove worktree" },
  },
};

// Each unused image by itself when the engine listed them; its prune of
// unused images only where it could not.
const dockerLevel = (action: StopAction, others: ReadonlyArray<StopAction>): Said => {
  switch (action.kind) {
    case "PruneDanglingImages":
    case "PodmanPruneDanglingImages":
    case "PruneBuildCache":
      return "Safe";
    case "RemoveImage":
    case "RemoveContainer":
      return "Deeper";
    case "PruneUnusedImages":
    case "PodmanPruneUnusedImages":
      return others.some((one) => one.kind === "RemoveImage") ? null : "Deeper";
    case "RemoveVolume":
      return null;
    default:
      return "Generic";
  }
};

export const dockerStops: StopRules = {
  labels: { Safe: "Safe", Deeper: "All unused" },
  level: dockerLevel,
  removals: {
    DeleteInstance: {
      label: "Delete VM",
      owner: true,
      withheld: [WITHHELD.docker, "DeeperByHand"],
    },
  },
};

// Safe, then everything unused.
export const unusedStops: StopRules = { labels: { Safe: "Safe", Deeper: "All unused" } };

export const downloadStops: StopRules = {
  labels: { Safe: "Safe", Deeper: "All" },
  level: byKind({ TrashUsedInstaller: "Safe", TrashIdleDownload: "Deeper" }),
};

// The generic rule alone: a light pick (preselectOf) is Safe, any
// other action Deeper.
export const allStops: StopRules = { labels: { Safe: "Safe", Deeper: "All" } };

export const levelOf = (
  rules: StopRules,
  action: StopAction,
  all: ReadonlyArray<StopAction>,
): Level | null => {
  if (action.reportOnly) return null;
  const said = rules.level === undefined ? "Generic" : rules.level(action, all);
  return said === "Generic" ? genericLevel(rules, action) : said;
};
