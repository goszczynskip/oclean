// Measured items for the Disk panel's tree tests: a repository with a linked
// worktree (its dependencies, build output and branch, the branch on its
// remote), a branch without a worktree, and apps; each with the depth stops
// the server derives for it (src/engine/stops.ts), as `measure --items` sends
// them.
import assert from "node:assert/strict";
import type { ItemAction, ItemNode, MeasureItem } from "../../plugin/src/rpc.ts";
import { categoryTree } from "../../plugin/src/gui/disk/tree/build.ts";
import {
  type CategoryTree,
  type Group,
  type Leaf,
  leavesOf,
  type TreeNode,
} from "../../plugin/src/gui/disk/tree/types.ts";
import type { StopAction } from "../../src/engine/stops.ts";
import { stopsOf } from "../../src/engine/stops.ts";
import { GB } from "../../src/text/bytes.ts";

export const MAIN = "/w/app";
export const FEAT = "/w/app-feat";

export const node = (id: string, parent: string | null, facts: ItemNode["facts"]): ItemNode => ({
  id,
  parent: parent === null ? null : { _tag: "Node", id: parent },
  label: id,
  facts,
  holder: null,
  location: null,
});

export const action = (
  id: string,
  at: string | null,
  fields: Partial<ItemAction> = {},
): ItemAction => ({
  id,
  kind: id,
  label: id,
  mode: "Default",
  alternativeOf: null,
  preselect: true,
  risk: "Low",
  regenerates: "Rebuilt",
  frees: 0,
  why: `why ${id}`,
  details: null,
  effect: "ToolCommand",
  hint: null,
  open: null,
  safety: "Safe",
  node: at === null ? null : { id: at, whole: true },
  due: true,
  ...fields,
});

const nodes: ReadonlyArray<ItemNode> = [
  node("repo", null, { _tag: "Repo" }),
  node(`worktree:${MAIN}`, "repo", {
    _tag: "Worktree",
    path: MAIN,
    main: true,
    branch: "main",
    dirty: 0,
  }),
  node(`worktree:${FEAT}`, "repo", {
    _tag: "Worktree",
    path: FEAT,
    main: false,
    branch: "feat",
    dirty: 1,
  }),
  {
    ...node(`dependencies:${FEAT}#pnpm`, `worktree:${FEAT}`, {
      _tag: "Dependencies",
      tool: "pnpm",
    }),
    label: "node_modules (pnpm)",
  },
  { ...node(`artifacts:${FEAT}`, `worktree:${FEAT}`, { _tag: "BuildArtifacts" }), label: "dist" },
  {
    ...node("branch:main", "repo", {
      _tag: "Branch",
      name: "main",
      pr: null,
      upstream: "origin/main",
      pushed: true,
    }),
    location: "local",
  },
  {
    ...node("branch:feat", "repo", {
      _tag: "Branch",
      name: "feat",
      pr: { number: 42, state: "Merged", url: "u" },
      upstream: "origin/feat",
      pushed: true,
    }),
    location: "both",
  },
  node("remote:origin/feat", "branch:feat", {
    _tag: "RemoteBranch",
    remote: "origin",
    name: "feat",
  }),
  {
    ...node("branch:spike", "repo", {
      _tag: "Branch",
      name: "spike",
      pr: null,
      upstream: null,
      pushed: false,
    }),
    label: "spike",
    location: "local",
  },
];

const claim = (path: string, at: string | null, bytes: number) => ({
  path,
  facet: null,
  bytes,
  unreadable: false,
  node: at,
});

export const base = (
  fields: Partial<MeasureItem> & Pick<MeasureItem, "key" | "category">,
): MeasureItem => ({
  label: fields.key,
  path: null,
  bytes: 0,
  reclaimableBytes: 0,
  potentialBytes: 0,
  project: null,
  detail: null,
  lastUsed: null,
  kept: null,
  keepable: false,
  ...fields,
});

export const repo: MeasureItem = base({
  category: "Repos",
  key: `repos/${MAIN}`,
  label: "app",
  path: MAIN,
  bytes: 1200,
  claims: [
    claim(MAIN, `worktree:${MAIN}`, 200),
    claim(`${MAIN}/.git`, "repo", 100),
    claim(FEAT, `worktree:${FEAT}`, 100),
    claim(`${FEAT}/node_modules`, `dependencies:${FEAT}#pnpm`, 600),
    claim(`${FEAT}/dist`, `artifacts:${FEAT}`, 200),
  ],
  nodes,
  actions: [
    action("gc", "repo", { kind: "GitGc", node: { id: "repo", whole: false }, frees: 50 }),
    action("remove-feat", `worktree:${FEAT}`, {
      kind: "RemoveWorktree",
      frees: 900,
      safety: "Destructive",
      preselect: false,
      risk: "High",
    }),
    action("deps", `dependencies:${FEAT}#pnpm`, { kind: "RemoveDependencies", frees: 600 }),
    action("build", `artifacts:${FEAT}`, {
      kind: "RemoveArtifacts",
      frees: 200,
      due: false,
      preselect: false,
    }),
    action("delete-feat", "branch:feat", { kind: "DeleteLocalBranch", frees: 0 }),
    action("delete-remote", "remote:origin/feat", {
      kind: "DeleteRemoteBranch",
      safety: "Destructive",
      risk: "External",
      preselect: false,
    }),
    action("delete-spike", "branch:spike", {
      kind: "DeleteLocalBranch",
      safety: "Destructive",
      due: false,
      preselect: false,
    }),
    action("notice", null, { kind: "Notice", effect: "ReportOnly" }),
  ],
});

// An app: caches (Safe), offline copies (Deeper), and uninstalling it whole,
// as the server sends it.
export const app = (key: string, label: string, fields: Partial<MeasureItem> = {}): MeasureItem =>
  served(appItem(key, label, fields), "appFootprint");

const appItem = (key: string, label: string, fields: Partial<MeasureItem>): MeasureItem =>
  base({
    category: "Apps",
    key,
    label,
    path: `/Applications/${label}.app`,
    bytes: 7 * GB,
    actions: [
      action(`${key}:caches`, null, { kind: "ClearCaches", label: "Clear caches", frees: 2 * GB }),
      action(`${key}:offline`, null, {
        kind: "ClearOfflineCaches",
        label: "Clear offline copies",
        frees: GB,
        preselect: false,
        risk: "Medium",
      }),
      action(`${key}:uninstall`, "app", {
        kind: "Uninstall",
        label: "Uninstall",
        mode: "Deeper",
        alternativeOf: `${key}:caches`,
        frees: 7 * GB,
        preselect: false,
        safety: "Destructive",
        risk: "High",
        node: { id: "app", whole: true },
      }),
    ],
    nodes: [node("app", null, { _tag: "Part", kind: "App" })],
    ...fields,
  });

const stopActionOf = (one: ItemAction): StopAction => ({
  id: one.id,
  kind: one.kind,
  mode: one.mode,
  alternativeOf: one.alternativeOf,
  preselect: one.preselect,
  safety: one.safety,
  reportOnly: one.effect === "ReportOnly",
  frees: one.frees,
  node: one.node === null ? null : (one.node as StopAction["node"]),
  due: one.due,
  hint: one.hint,
});

// The item as the server sends it: with the stops its driver's rules give
// it, and its nodes' own.
export const served = (item: MeasureItem, driver: string): MeasureItem => {
  const stops = stopsOf(
    driver,
    (item.actions ?? []).map((one) => stopActionOf(one)),
    item.nodes ?? [],
  );
  return {
    ...item,
    stops: stops.stops,
    ...(item.nodes === undefined
      ? {}
      : {
          nodes: item.nodes.map((one) => {
            const own = stops.nodes.find((found) => found.node === one.id)?.stops;
            return own === undefined ? one : { ...one, stops: own };
          }),
        }),
  };
};

export const servedRepo = served(repo, "repos");

// The tree and what tests find in it.
export const options = { now: 0, tools: [], keptOf: (item: MeasureItem) => item.kept };

export const treeOf = (
  items: ReadonlyArray<MeasureItem>,
  category = items[0]?.category ?? "Apps",
) => categoryTree(category, items, options);

export const find = (at: TreeNode, label: string): TreeNode | undefined => {
  if (at.label === label) return at;
  if (at._tag === "Leaf") return undefined;
  return at.children.map((child) => find(child, label)).find((one) => one !== undefined);
};

export const group = (at: TreeNode, label: string): Group => {
  const found = find(at, label);
  return found?._tag === "Group" ? found : assert.fail(`a group ${label}`);
};

export const leaf = (at: TreeNode, id: string): Leaf =>
  leavesOf(at).find((one) => one.id === id) ?? assert.fail(`a leaf ${id}`);

export const rootOf = (tree: CategoryTree): Group => {
  const [root] = tree.roots;
  return root?._tag === "Group" ? root : assert.fail("an owner");
};

export const ids = (chosen: ReadonlyArray<{ readonly id: string }>) => chosen.map((one) => one.id);
