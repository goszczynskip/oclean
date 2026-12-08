// The stops oracle's model of an owner's depth stops, written from the level
// table in src/engine/stopRules.ts's header and the owner's decisions, not
// from its code: each action's level by its driver, then Safe, Deeper (Safe
// and Deeper, a Deeper action replacing its Default) and the whole removal
// (the largest action removing the owner, with the Whole actions that go
// with it); empty stops and one repeating the stop before are left out. A
// worktree's own: its Safe actions at and below it, then its removal. A
// removal its driver withholds (owner decision 2026-12-05) is its owner's
// last stop all the same, blocked with every reason given, taking nothing.
import { OWNER_REMOVALS, type SpecAction, type SpecOwner } from "./owners.ts";
import { WITHHELD_KINDS } from "./withheld.ts";
import { freesOf } from "./settle.ts";

type Level = "Safe" | "Deeper" | "Whole" | null;

const generic = (action: SpecAction): Level => {
  if (OWNER_REMOVALS.has(action.kind)) return "Whole";
  return action.preselect && action.alternativeOf === null ? "Safe" : "Deeper";
};

const repos = (action: SpecAction): Level | undefined => {
  if (action.kind === "PruneWorktrees") return "Safe";
  if (["RemoveArtifacts", "RemoveDependencies", "GitGc"].includes(action.kind))
    return action.due ? "Safe" : null;
  if (["RemoveWorktree", "DeleteLocalBranch", "DeleteRemoteBranch"].includes(action.kind)) {
    return action.due ? "Deeper" : null;
  }
  if (action.kind === "Archive") return "Whole";
  return action.kind === "TrashIgnored" ? null : undefined;
};

const APPS: Readonly<Record<string, Level>> = {
  ClearCaches: "Safe",
  ClearOfflineCaches: "Deeper",
  RemoveOldVersions: "Deeper",
  ResetApp: null,
};

const DOWNLOADS: Readonly<Record<string, Level>> = {
  TrashUsedInstaller: "Safe",
  TrashIdleDownload: "Deeper",
};

const docker = (action: SpecAction, all: ReadonlyArray<SpecAction>): Level | undefined => {
  if (["PruneDanglingImages", "PodmanPruneDanglingImages", "PruneBuildCache"].includes(action.kind))
    return "Safe";
  if (action.kind === "RemoveImage" || action.kind === "RemoveContainer") return "Deeper";
  if (action.kind === "PruneUnusedImages" || action.kind === "PodmanPruneUnusedImages") {
    return all.some((one) => one.kind === "RemoveImage") ? null : "Deeper";
  }
  return action.kind === "RemoveVolume" ? null : undefined;
};

const byTable = (table: Readonly<Record<string, Level>>, action: SpecAction): Level | undefined =>
  action.kind in table ? (table[action.kind] ?? null) : undefined;

export const levelOf = (owner: SpecOwner, action: SpecAction): Level => {
  if (action.reportOnly) return null;
  const all = owner.actions;
  const said =
    owner.driver === "repos"
      ? repos(action)
      : owner.driver === "appFootprint"
        ? byTable(APPS, action)
        : owner.driver === "docker"
          ? docker(action, all)
          : owner.driver === "downloads"
            ? byTable(DOWNLOADS, action)
            : undefined;
  return said === undefined ? generic(action) : said;
};

// What each driver calls its stops (the manifest's words), and its removals.
const LABELS: Readonly<Record<string, { readonly Safe: string; readonly Deeper: string }>> = {
  repos: { Safe: "Safe", Deeper: "Merged & idle" },
  appFootprint: { Safe: "Safe", Deeper: "Deeper" },
  docker: { Safe: "Safe", Deeper: "All unused" },
  xcode: { Safe: "Safe", Deeper: "All unused" },
  downloads: { Safe: "Safe", Deeper: "All" },
  packageManagers: { Safe: "Safe", Deeper: "All" },
};

const REMOVAL_LABELS: Readonly<Record<string, string>> = {
  Uninstall: "Delete app",
  RemoveLeftovers: "Remove leftovers",
  TrashRepo: "Remove repo",
  TrashOriginal: "Remove repo",
  RemoveWorktree: "Remove worktree",
  DeleteInstance: "Delete VM",
};

export const labelOf = (owner: SpecOwner, stop: ModelStop, removalKind: string | null) => {
  if (stop.blocked !== null) return withheldLabelOf(owner);
  if (stop.id === "Whole") return REMOVAL_LABELS[removalKind ?? ""] ?? "Remove";
  return LABELS[owner.driver]?.[stop.id] ?? stop.id;
};

export interface ModelStop {
  readonly id: "Safe" | "Deeper" | "Whole";
  readonly actions: ReadonlyArray<string>;
  readonly wholeAction: string | null;
  readonly destructive: boolean;
  readonly frees: number;
  readonly complete: boolean;
  readonly blocked: string | null;
}

const withoutReplaced = (actions: ReadonlyArray<SpecAction>) => {
  const replaced = new Set(
    actions.flatMap((one) => (one.alternativeOf === null ? [] : [one.alternativeOf])),
  );
  return actions.filter((one) => !replaced.has(one.id));
};

const stop = (
  owner: SpecOwner,
  id: ModelStop["id"],
  actions: ReadonlyArray<SpecAction>,
  whole: SpecAction | null,
): ModelStop => {
  const ids = new Set(actions.map((one) => one.id));
  const frees = freesOf(owner, ids);
  return {
    id,
    actions: actions.map((one) => one.id),
    wholeAction: whole?.id ?? null,
    destructive: actions.some((one) => one.lost),
    frees: frees.bytes,
    complete: frees.known,
    blocked: null,
  };
};

// The owner's removal withheld: called as the removal is, blocked with why.
const withheldStop = (owner: SpecOwner): ModelStop | null => {
  const withheld = owner.actions.filter((one) => one.reportOnly && one.kind in WITHHELD_KINDS);
  const [first] = withheld;
  if (first === undefined) return null;
  return {
    id: "Whole",
    actions: [],
    wholeAction: null,
    destructive: false,
    frees: 0,
    complete: true,
    blocked: [...new Set(withheld.map((one) => one.reason ?? ""))].join("; "),
  };
};

// What a withheld stop is called: as the removal it stands for.
export const withheldLabelOf = (owner: SpecOwner) => {
  const first = owner.actions.find((one) => one.reportOnly && one.kind in WITHHELD_KINDS);
  return REMOVAL_LABELS[WITHHELD_KINDS[first?.kind ?? ""] ?? ""] ?? "Remove";
};

const distinct = (stops: ReadonlyArray<ModelStop>) => {
  const kept: Array<ModelStop> = [];
  for (const one of stops) {
    const before = kept.at(-1);
    const same =
      before !== undefined &&
      before.actions.length === one.actions.length &&
      before.actions.every((id) => one.actions.includes(id));
    if (one.actions.length > 0 && !same) kept.push(one);
  }
  return kept;
};

export const ownerStopsOf = (owner: SpecOwner): ReadonlyArray<ModelStop> => {
  const at = (levels: ReadonlyArray<Level>) =>
    owner.actions.filter((one) => levels.includes(levelOf(owner, one)));
  const wholes = at(["Whole"]);
  const removal = wholes
    .filter((one) => OWNER_REMOVALS.has(one.kind))
    .toSorted((a, b) => (b.frees ?? 0) - (a.frees ?? 0))[0];
  const whole =
    removal === undefined
      ? []
      : [
          stop(
            owner,
            "Whole",
            wholes.filter((one) => one === removal || !OWNER_REMOVALS.has(one.kind)),
            removal,
          ),
        ];
  const offered = distinct([
    stop(owner, "Safe", withoutReplaced(at(["Safe"])), null),
    stop(owner, "Deeper", withoutReplaced(at(["Safe", "Deeper"])), null),
    ...whole,
  ]);
  const blocked = whole.length === 0 ? withheldStop(owner) : null;
  return blocked === null ? offered : [...offered, blocked];
};

const below = (owner: SpecOwner, node: string, id: string | null): boolean => {
  for (let at = id; at !== null; at = owner.nodes.find((one) => one.id === at)?.parent ?? null) {
    if (at === node) return true;
  }
  return false;
};

const worktreeStops = (owner: SpecOwner, node: string) => {
  const removal = owner.actions.find((one) => one.node === node && one.whole);
  if (removal === undefined) return [];
  const safe = owner.actions.filter(
    (one) => one !== removal && levelOf(owner, one) === "Safe" && below(owner, node, one.node),
  );
  const stops = distinct([
    stop(owner, "Safe", withoutReplaced(safe), null),
    stop(owner, "Whole", [removal], removal),
  ]);
  return [{ node, stops }];
};

// Each worktree that has a removal: its own stops (only a repository's
// worktrees carry them).
export const worktreeStopsOf = (owner: SpecOwner) =>
  owner.driver === "repos"
    ? owner.nodes
        .filter((node) => node.facts._tag === "Worktree")
        .flatMap((node) => worktreeStops(owner, node.id))
    : [];
