// An owner's graph (src/engine/graph.ts): the engine settles what a driver
// gives it (one node per id, a parent that is missing or closes a loop
// becomes the owner), and derives from it which actions subsume which (a
// layer removed whole takes everything below it on this disk, never a
// branch on a remote), what a choice frees together (each byte once), a
// node's bytes, and what holds a path for a node of another driver.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  ancestorsOf,
  freedTogether,
  holderOf,
  type OwnerNode,
  settleNodes,
  subsumersOf,
  subtreeBytes,
} from "../src/engine/graph.ts";
import { NodeId } from "../src/engine/ids.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";

const id = (text: string) => NodeId.make(text);
const under = (parent: string) => ({ _tag: "Node", id: id(parent) }) as const;

const node = (name: string, parent: string | null, facts: OwnerNode["facts"]): OwnerNode => ({
  id: id(name),
  parent: parent === null ? null : under(parent),
  label: name,
  facts,
});

const worktree = (path: string) =>
  ({
    _tag: "Worktree",
    path: AbsolutePath.make(path),
    main: false,
    branch: "feat",
    dirty: 0,
  }) as const;

// A repository with a worktree holding pnpm's dependencies and build
// artifacts, and a branch that is on its remote.
const project: ReadonlyArray<OwnerNode> = [
  node("repo", null, { _tag: "Repo" }),
  node("wt", "repo", worktree("/w")),
  node("deps", "wt", { _tag: "Dependencies", tool: "pnpm" }),
  node("build", "wt", { _tag: "BuildArtifacts" }),
  node("branch", "repo", {
    _tag: "Branch",
    name: "feat",
    pr: null,
    upstream: "origin/feat",
    pushed: true,
  }),
  node("remote", "branch", { _tag: "RemoteBranch", remote: "origin", name: "feat" }),
];

const action = (name: string, at: string, whole: boolean, frees = 0) => ({
  id: name,
  node: { id: id(at), whole },
  frees,
});

describe("the engine settles a driver's graph", () => {
  test("the first node of an id stands; a missing parent or a loop hangs under the owner", () => {
    const settled = settleNodes([
      node("a", null, { _tag: "Repo" }),
      node("a", "b", { _tag: "Ignored" }),
      node("orphan", "gone", { _tag: "Ignored" }),
      node("x", "y", { _tag: "Ignored" }),
      node("y", "x", { _tag: "Ignored" }),
    ]);
    assert.deepEqual(
      settled.map((one) => [one.id, one.parent]),
      [
        ["a", null],
        ["orphan", null],
        ["x", null],
        ["y", null],
      ],
    );
  });

  test("ancestors are listed nearest first", () => {
    assert.deepEqual(ancestorsOf(project).get("deps"), ["wt", "repo"]);
    assert.deepEqual(ancestorsOf(project).get("repo"), []);
  });
});

describe("a parent action subsumes its children", () => {
  const actions = [
    action("trash-repo", "repo", true),
    action("gc", "repo", false),
    action("remove-wt", "wt", true, 900),
    action("remove-deps", "deps", true, 600),
    action("remove-build", "build", true, 200),
    action("delete-branch", "branch", true),
    action("delete-remote", "remote", true),
  ];
  const subsumers = subsumersOf(actions, project);

  test("removing a worktree takes its dependencies and artifacts; the repository takes all on this disk", () => {
    assert.deepEqual(subsumers.get("remove-deps"), ["remove-wt", "trash-repo"]);
    assert.deepEqual(subsumers.get("remove-wt"), ["trash-repo"]);
    assert.deepEqual(subsumers.get("delete-branch"), ["trash-repo"]);
  });

  test("nothing local removes a branch on its remote; an action never subsumes its own node's", () => {
    assert.deepEqual(subsumers.get("delete-remote"), []);
    assert.deepEqual(subsumers.get("gc"), []);
    assert.deepEqual(subsumers.get("trash-repo"), []);
  });

  test("what a choice frees counts each byte once", () => {
    const chosen = actions.filter((one) => one.id.startsWith("remove"));
    assert.equal(freedTogether(chosen, project), 900);
    const layers = actions.filter((one) => one.id === "remove-deps" || one.id === "remove-build");
    assert.equal(freedTogether(layers, project), 800);
  });
});

test("a node's bytes are its claims' and its descendants'", () => {
  const bytes = subtreeBytes(project, [
    { node: "deps", bytes: 600 },
    { node: "build", bytes: 200 },
    { node: "wt", bytes: 100 },
    { node: null, bytes: 7 },
    { node: "elsewhere", bytes: 9 },
  ]);
  assert.equal(bytes.get("wt"), 900);
  assert.equal(bytes.get("repo"), 900);
  assert.equal(bytes.get("branch"), 0);
});

test("a path is held by the deepest claim of anyone but the residual", () => {
  const claims = [
    { path: "/Users/me", driver: "residual" },
    { path: "/Users/me/code/app", driver: "repos" },
    { path: "/Users/me/code/app/node_modules", driver: "repos" },
  ];
  assert.equal(holderOf(claims, "/Users/me/code/app/src", "residual")?.path, "/Users/me/code/app");
  assert.equal(holderOf(claims, "/Users/me/elsewhere", "residual"), null);
  assert.equal(holderOf(claims, "/Users/me/code/application", "residual"), null);
});
