// What a node's facts say as stored: a worktree's uncommitted count, a draft
// pull request, and the container engines' images, containers, volumes and
// build cache.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Schema } from "effect";
import { NodeFacts } from "../src/engine/graph.ts";

const Stored = Schema.fromJsonString(NodeFacts);
const decode = Schema.decodeUnknownSync(Stored);
const encode = Schema.encodeSync(Stored);

const worktree = (dirty: unknown) =>
  JSON.stringify({ _tag: "Worktree", path: "/r/w", main: false, branch: "feat", dirty });

describe("a worktree's uncommitted changes", () => {
  test("are a count, or null when git was not asked; yes or no is refused", () => {
    assert.deepEqual(decode(worktree(3)), JSON.parse(worktree(3)));
    assert.equal((decode(worktree(null)) as { dirty: null }).dirty, null);
    assert.throws(() => decode(worktree(true)));
  });

  test("a count is stored as a count, never as yes or no", () => {
    const facts = decode(worktree(2));
    assert.equal(JSON.parse(encode(facts)).dirty, 2);
  });

  test("a fraction or a word is refused", () => {
    assert.throws(() => decode(worktree(1.5)));
    assert.throws(() => decode(worktree("yes")));
  });
});

test("a branch's pull request may be a draft", () => {
  const branch = {
    _tag: "Branch",
    name: "feat",
    pr: { number: 7, state: "Draft", url: "https://example.test/pr/7" },
    upstream: "origin/feat",
    pushed: true,
  };
  assert.deepEqual(decode(JSON.stringify(branch)), branch);
  assert.throws(() => decode(JSON.stringify({ ...branch, pr: { ...branch.pr, state: "Open?" } })));
});

test("an engine's image, stopped container, volume and build cache round-trip", () => {
  const all = [
    {
      _tag: "Image",
      id: "sha256:1",
      repository: "python",
      tag: "3.12-slim",
      bytes: 43_920_000,
      created: 1_796_000_000,
      containers: 0,
      usedBy: [],
    },
    {
      _tag: "Container",
      id: "c1",
      name: "pg-test",
      image: "postgres:15",
      state: "exited",
      status: "Exited (0) 2 months ago",
      bytes: 0,
      created: null,
    },
    {
      _tag: "Volume",
      name: "pgdata",
      bytes: 2_300_000_000,
      usedBy: [{ name: "pg-test", running: false }],
    },
    { _tag: "BuildCache", bytes: 2_340_000_000, records: 74, idle: 70 },
    { _tag: "DanglingImages", count: 6, bytes: 1_140_000_000 },
  ];
  for (const facts of all) assert.deepEqual(decode(encode(decode(JSON.stringify(facts)))), facts);
});
