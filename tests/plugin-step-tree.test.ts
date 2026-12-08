// The step tree: folders shared by steps, compressed chains, and selection.
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  groupSteps,
  startsOpen,
  tickOf,
  type Folder,
  type Node,
} from "../plugin/src/gui/stepTree.ts";

const s = (ref: string, subject: string, frees = 100) => ({ ref, subject, frees });

const folder = (node: Node<ReturnType<typeof s>> | undefined): Folder<ReturnType<typeof s>> => {
  assert.ok(node !== undefined && node._tag === "Folder");
  return node;
};

const ROOT = "/Users/me/Workspace";

test("a chain of single-child folders is one node", () => {
  const tree = groupSteps(
    [s("a", `${ROOT}/work/client/app/one`), s("b", `${ROOT}/work/client/app/two`)],
    [ROOT],
  );
  assert.equal(tree.length, 1);
  const top = folder(tree[0]);
  assert.equal(top.label, "work/client/app");
  assert.equal(top.path, `${ROOT}/work/client/app`);
  assert.equal(top.children.length, 2);
});

test("a folder holding one step is that step, not a group", () => {
  const tree = groupSteps(
    [s("a", `${ROOT}/work/one`), s("b", `${ROOT}/play/x/two`), s("c", `${ROOT}/play/y/three`)],
    [ROOT],
  );
  const kinds = tree.map((node) => node._tag);
  assert.deepEqual(kinds.toSorted(), ["Folder", "Step"]);
  const play = folder(tree.find((node) => node._tag === "Folder"));
  assert.equal(play.label, "play");
  assert.deepEqual(
    play.children.map((node) => node._tag),
    ["Step", "Step"],
  );
});

test("a group carries its bytes, count and step ids", () => {
  const tree = groupSteps(
    [s("a", `${ROOT}/w/a/x`, 10), s("b", `${ROOT}/w/a/y`, 30), s("c", `${ROOT}/w/b/z`, 5)],
    [ROOT],
  );
  const top = folder(tree[0]);
  assert.equal(top.bytes, 45);
  assert.equal(top.count, 3);
  assert.deepEqual(top.refs.toSorted(), ["a", "b", "c"]);
  const inner = folder(top.children[0]);
  assert.equal(inner.label, "a");
  assert.equal(inner.bytes, 40);
});

test("groups and leaves sort by bytes, then path", () => {
  const tree = groupSteps(
    [
      s("a", `${ROOT}/big/x`, 500),
      s("b", `${ROOT}/big/y`, 500),
      s("c", `${ROOT}/zeta`, 100),
      s("d", `${ROOT}/alpha`, 100),
    ],
    [ROOT],
  );
  const names = tree.map((node) => (node._tag === "Step" ? node.step.ref : node.label));
  assert.deepEqual(names, ["big", "d", "c"]);
});

test("the longest matching root decides what the labels are relative to", () => {
  const tree = groupSteps(
    [s("a", `${ROOT}/deep/p/one`), s("b", `${ROOT}/deep/p/two`)],
    [ROOT, `${ROOT}/deep`],
  );
  assert.equal(folder(tree[0]).label, "p");
});

test("paths outside every root are grouped below their common prefix", () => {
  const tree = groupSteps(
    [s("a", "/opt/stuff/a/one"), s("b", "/opt/stuff/a/two"), s("c", "/opt/stuff/b/three")],
    [ROOT],
  );
  assert.equal(tree.length, 2);
  const group = folder(tree[0]);
  assert.equal(group.label, "a");
  assert.equal(group.path, "/opt/stuff/a");
  assert.equal(group.count, 2);
  assert.equal(tree[1]?._tag, "Step");
  assert.equal(groupSteps([s("a", "/opt/x/one")]).length, 1);
  assert.equal(groupSteps([s("a", "/opt/x/one")])[0]?._tag, "Step");
});

test("no steps, no tree", () => {
  assert.deepEqual(groupSteps([]), []);
});

test("a checkbox is none, some or all of its steps", () => {
  const refs = ["a", "b", "c"];
  assert.equal(tickOf(refs, new Set()), "none");
  assert.equal(tickOf(refs, new Set(["a", "zzz"])), "some");
  assert.equal(tickOf(refs, new Set(refs)), "all");
});

test("groups of up to five steps start open", () => {
  assert.equal(startsOpen({ count: 5 }), true);
  assert.equal(startsOpen({ count: 6 }), false);
});
