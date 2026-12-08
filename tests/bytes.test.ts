// Byte counts held within bounds: what an entry could free is whole bytes,
// never negative and never more than it holds.
import assert from "node:assert/strict";
import { test } from "vitest";
import { clampBytes } from "../src/text/bytes.ts";

test("a negative count is none", () => {
  assert.equal(clampBytes(-5, 100), 0);
});

test("a count above the bound is the bound", () => {
  assert.equal(clampBytes(150, 100), 100);
});

test("a count within the bound is rounded to whole bytes", () => {
  assert.equal(clampBytes(41.6, 100), 42);
  assert.equal(clampBytes(0, 0), 0);
});
