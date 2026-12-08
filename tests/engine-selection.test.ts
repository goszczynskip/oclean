// What a selection in a measurement stands for (engine/selection.ts): a stop
// expands to its actions (the same definition the item shows), actions come
// by id, and what a chosen whole removal subsumes is dropped; a branch on its
// remote never is. What it names that is not there is refused.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { OwnerNode } from "../src/engine/graph.ts";
import { NodeId } from "../src/engine/ids.ts";
import { type Chooseable, named, resolveSelection } from "../src/engine/selection.ts";
import type { StopAction } from "../src/engine/stops.ts";

const action = (id: string, fields: Partial<StopAction> = {}): StopAction => ({
  id,
  kind: id,
  mode: "Default",
  alternativeOf: null,
  preselect: false,
  safety: "Safe",
  reportOnly: false,
  frees: 10,
  node: null,
  due: true,
  hint: null,
  ...fields,
});

const node = (id: string, parent: string | null, facts: OwnerNode["facts"]): OwnerNode => ({
  id: NodeId.make(id),
  parent: parent === null ? null : { _tag: "Node", id: NodeId.make(parent) },
  label: id,
  facts,
});

const at = (id: string, whole = true) => ({ node: { id: NodeId.make(id), whole } });

const app: Chooseable = {
  key: "appFootprint/com.figma.Desktop",
  driver: "appFootprint",
  actions: [
    action("caches", { kind: "ClearCaches", preselect: true }),
    action("offline", { kind: "ClearOfflineCaches" }),
    action("uninstall", {
      kind: "Uninstall",
      mode: "Deeper",
      alternativeOf: "caches",
      safety: "Destructive",
      ...at("app"),
    }),
  ],
  nodes: [node("app", null, { _tag: "Part", kind: "App" })],
};

const repo: Chooseable = {
  key: "repos//r",
  driver: "repos",
  actions: [
    action("artifacts", { kind: "RemoveArtifacts", ...at("build") }),
    action("deps", { kind: "RemoveDependencies", ...at("deps") }),
    action("worktree", { kind: "RemoveWorktree", ...at("wt") }),
    action("remote", { kind: "DeleteRemoteBranch", due: false, ...at("remote") }),
    action("archive", { kind: "Archive", ...at("repo", false) }),
    action("trash", { kind: "TrashOriginal", ...at("repo") }),
  ],
  nodes: [
    node("repo", null, { _tag: "Repo" }),
    node("wt", "repo", {
      _tag: "Worktree",
      path: "/r/w" as never,
      main: false,
      branch: "w",
      dirty: 0,
    }),
    node("deps", "wt", { _tag: "Dependencies", tool: "pnpm" }),
    node("build", "wt", { _tag: "BuildArtifacts" }),
    node("branch", "repo", {
      _tag: "Branch",
      name: "w",
      pr: null,
      upstream: "origin/w",
      pushed: true,
    }),
    node("remote", "branch", { _tag: "RemoteBranch", remote: "origin", name: "w" }),
  ],
};

const owners = [app, repo];

const resolved = (selection: Parameters<typeof resolveSelection>[0]) => {
  const result = resolveSelection(selection, owners);
  return result._tag === "Actions" ? result.ids : result.reason;
};

describe("a selection", () => {
  test("names the owners it means by key and the actions by id", () => {
    assert.deepEqual(named(["x", { action: "y" }, { owner: app.key, stop: "Safe" }]), {
      owners: [app.key],
      actions: ["x", "y"],
    });
  });

  test("an owner's stop is that stop's actions; plain ids work as they always did", () => {
    assert.deepEqual(resolved([{ owner: app.key, stop: "Deeper" }]), ["caches", "offline"]);
    assert.deepEqual(resolved(["caches", { action: "offline" }]), ["caches", "offline"]);
  });

  test("a node's stop is its own: a worktree's Safe takes what is below it", () => {
    assert.deepEqual(resolved([{ owner: repo.key, node: "wt", stop: "Safe" }]), [
      "artifacts",
      "deps",
    ]);
  });

  test("an app uninstalled takes its caches picked beside it", () => {
    assert.deepEqual(resolved([{ owner: app.key, stop: "Safe" }, "uninstall"]), ["uninstall"]);
  });

  test("a worktree removed takes its dependencies and build output", () => {
    assert.deepEqual(resolved(["deps", "artifacts", "worktree"]), ["worktree"]);
  });

  test("a repository removed takes its worktrees, keeps the archive made before it, and never a remote branch", () => {
    assert.deepEqual(resolved(["worktree", "remote", { owner: repo.key, stop: "Whole" }]), [
      "remote",
      "archive",
      "trash",
    ]);
  });

  test("both ways of one item picked by hand stay: the run asks which", () => {
    const xcode: Chooseable = {
      key: "xcode/sims",
      driver: "xcode",
      actions: [
        action("erase"),
        action("delete", { mode: "Deeper", alternativeOf: "erase", safety: "Destructive" }),
      ],
      nodes: [],
    };
    assert.deepEqual(resolveSelection(["erase", "delete"], [xcode]), {
      _tag: "Actions",
      ids: ["erase", "delete"],
    });
  });

  test("an owner, a stop or an action the measurement does not have is refused", () => {
    assert.match(String(resolved([{ owner: "docker/x", stop: "Safe" }])), /no owner docker\/x/);
    assert.match(
      String(resolved([{ owner: repo.key, node: "wt", stop: "Deeper" }])),
      /no Deeper stop/,
    );
    assert.match(String(resolved(["missing"])), /no action missing/);
  });
});
