// The one way a test says it needs macOS itself, and why: a real Apple tool (plutil, mdls, xattr)
// or a macOS kernel behaviour (O_EXLOCK). `macOnly(why)("name", body)` runs in every `pnpm check`
// on a Mac and is skipped elsewhere (CI runs on Linux; macos.yml runs them daily). A test of logic needs no Mac: it gets a
// fixture or a double instead. tests/platform-skips.test.ts holds every platform skip to this
// helper and names and counts the tests that need a Mac.
import { test } from "vitest";

const ON_MAC = process.platform === "darwin";

export const macOnly = (why: string): typeof test.skip => {
  if (why.trim() === "") throw new Error("macOnly: say why the test needs macOS");
  return ON_MAC ? test : test.skip;
};
