// Every test that needs macOS says so through one helper (tests/support/macOnly.ts), with why: no
// other test file reads the platform it runs on, so none skips itself elsewhere in silence. The
// tests that need a Mac are counted and named here: CI runs on Linux and skips them, the owner's
// `pnpm check` on a Mac runs them all, and a new one is added to MAC_ONLY on purpose.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { describe, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const HELPER = "tests/support/macOnly.ts";

// file → why each of its tests needs macOS.
const MAC_ONLY: ReadonlyArray<readonly [string, string]> = [
  [
    "tests/host-changed-since.test.ts",
    "xattr writes com.apple.quarantine and Spotlight's mdls reads the dates",
  ],
  ["tests/measure-graph.test.ts", "plutil decodes the plist"],
  [
    "tests/store-open-concurrent.test.ts",
    "setting aside holds the folder with open(2)'s O_EXLOCK, which Linux does not have",
  ],
  ["tests/store-scoped.test.ts", "the lock is open(2)'s O_EXLOCK, which Linux does not have"],
  ["tests/system.test.ts", "the lock is open(2)'s O_EXLOCK, which Linux does not have"],
];

const sources = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return [".ts", ".tsx"].includes(extname(entry.name)) ? [path] : [];
  });

const files = sources(join(ROOT, "tests")).map((path) => ({
  file: relative(ROOT, path).split(sep).join("/"),
  text: readFileSync(path, "utf8"),
}));

// What reads the platform the test runs on: Node's process global, or node:os's platform() / type().
const READS_PLATFORM =
  /process\.platform|\bos\.(platform|type)\(|import\s*\{[^}]*\b(platform|type)\b[^}]*\}\s*from\s*"(node:)?os"/u;

// Each macOnly call's file and reason, as written.
const macOnlyCalls = (file: string, text: string) =>
  [...text.matchAll(/\bmacOnly\(\s*"((?:[^"\\]|\\.)*)"/gu)].map(
    (match) => [file, match[1] ?? ""] as const,
  );

describe("platform skips", () => {
  test("only the macOnly helper reads the platform a test runs on", () => {
    const readers = files.filter(({ file, text }) => file !== HELPER && READS_PLATFORM.test(text));
    assert.deepEqual(
      readers.map(({ file }) => file),
      [],
      "skip a test that needs macOS with macOnly (tests/support/macOnly.ts), never on its own",
    );
  });

  test("the tests that need macOS are these, each with why", () => {
    const found = files
      .filter(({ file }) => file !== HELPER)
      .flatMap(({ file, text }) => macOnlyCalls(file, text))
      .toSorted(([a], [b]) => a.localeCompare(b));
    console.info(
      `${found.length} test(s) need macOS and run only there:\n${found
        .map(([file, why]) => `  ${file}: ${why}`)
        .join("\n")}`,
    );
    assert.deepEqual(found, MAC_ONLY, "add a test that needs macOS to MAC_ONLY on purpose");
  });
});
