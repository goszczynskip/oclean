// A recorded tool output from tests/fixtures, by its path inside that folder.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const fixture = (...path: ReadonlyArray<string>) =>
  readFileSync(join(import.meta.dirname, "..", "fixtures", ...path), "utf8");
