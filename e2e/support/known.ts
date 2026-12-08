// A test of a known bug runs as expected to fail (Vitest's `fails`); once the bug is fixed it
// fails, saying so: then take the bug out of this list.
import type { TestOptions } from "vitest";

const KNOWN: Readonly<Record<string, string>> = {};

// The options of a test of a known bug: expected to fail while it is listed.
export const known = (bug: string): TestOptions =>
  KNOWN[bug] === undefined ? {} : { fails: true };
