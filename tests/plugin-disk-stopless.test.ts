// An owner the server gave no stops, and the two ways of one item, in the
// Disk panel's tree (the laws: tests/oracles/selection.oracle.test.ts).
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { chosenOf } from "../plugin/src/gui/disk/tree/figures.ts";
import { canPutIn, EMPTY_PICK, mostOf, selectedBytes } from "../plugin/src/gui/disk/tree/pick.ts";
import { nodeState, toggleCategory, toggleNode } from "../plugin/src/gui/disk/tree/ticks.ts";
import { action, base, ids, leaf, node, rootOf, served, treeOf } from "./support/diskTree.ts";

// B3: the server gave the owner no stops (its every action the owner's own
// pick, an active repository): the panel makes none up.
describe("an owner the server gave no stops", () => {
  const active = served(
    base({
      category: "Repos",
      key: "repos//w/active",
      label: "active",
      path: "/w/active",
      bytes: 2000,
      nodes: [
        node("repo", null, { _tag: "Repo" }),
        node("wt", "repo", {
          _tag: "Worktree",
          path: "/w/active",
          main: true,
          branch: "main",
          dirty: 0,
        }),
        node("deps", "wt", { _tag: "Dependencies", tool: "pnpm" }),
      ],
      actions: [
        action("a:deps", "deps", { kind: "RemoveDependencies", due: false, frees: 800 }),
        action("a:ignored", "wt", {
          kind: "TrashIgnored",
          due: false,
          frees: 300,
          preselect: false,
          safety: "Destructive",
          node: { id: "wt", whole: false },
        }),
      ],
    }),
    "repos",
  );
  const tree = treeOf([active]);
  const root = rootOf(tree);

  test("no segment; its checkbox and its category's put nothing in; could free is what its rows free", () => {
    assert.deepEqual(active.stops, []);
    assert.deepEqual(root.stops, []);
    assert.equal(canPutIn(root), false);
    assert.equal(toggleNode(EMPTY_PICK, root, root).sel.size, 0);
    assert.equal(toggleCategory(EMPTY_PICK, tree).sel.size, 0);
    assert.equal(mostOf(root).bytes, 1100);
  });

  test("its rows are ticked by hand, counted, and its checkbox takes them out", () => {
    const byHand = toggleNode(EMPTY_PICK, leaf(root, "a:deps"), root);
    assert.deepEqual(ids(chosenOf(byHand, [tree])), ["a:deps"]);
    assert.equal(selectedBytes(byHand, root), 800);
    assert.equal(nodeState(byHand, root, root), "some");
    assert.equal(toggleNode(byHand, root, root).sel.size, 0);
  });
});

describe("the two ways of one item", () => {
  // D2: the two ways of one item are never ticked together.
  test("ticking one way of an item unticks the other", () => {
    const xcode = served(
      base({
        category: "DevTools",
        key: "xcode/sims",
        label: "Simulators",
        actions: [
          action("erase", null, { kind: "EraseSimulators", preselect: false, frees: 500 }),
          action("delete", null, {
            kind: "DeleteSimulators",
            mode: "Deeper",
            alternativeOf: "erase",
            preselect: false,
            frees: 1500,
          }),
        ],
      }),
      "xcode",
    );
    const tree = treeOf([xcode]);
    const root = rootOf(tree);
    const erased = toggleNode(EMPTY_PICK, leaf(root, "erase"), root);
    const both = toggleNode(erased, leaf(root, "delete"), root);
    assert.deepEqual([...both.sel], ["delete"]);
    assert.deepEqual([...toggleNode(both, leaf(root, "erase"), root).sel], ["erase"]);
  });
});
