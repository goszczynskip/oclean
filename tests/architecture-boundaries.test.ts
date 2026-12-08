// Which layer may import which. A layer is a top-level folder of src/ (or
// src/errors.ts, src/main.ts, src/ownFiles.ts), and in the plugin its window part (gui), its
// server part and what both share. The imports between layers today are
// frozen below: a new one fails until it is added here on purpose. Some never
// may be added at all: nothing but the entry point reaches the command line,
// only the command line runs workflows, the domain reaches no disk, process or
// database, and the window part reaches neither the CLI's code nor the
// server part (it has no Node; plugin/vite.config.ts refuses built-ins).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { describe, test } from "vitest";
import ts from "typescript";

const ROOT = join(import.meta.dirname, "..");

const layerOf = (file: string): string | null => {
  const [top, second = ""] = file.split("/");
  if (top === "src") return `src/${second.replace(/\.tsx?$/u, "")}`;
  if (!file.startsWith("plugin/src/")) return null;
  if (file.startsWith("plugin/src/gui")) return "plugin/gui";
  if (file.startsWith("plugin/src/server")) return "plugin/server";
  return "plugin/shared";
};

const ALLOWED: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["plugin/gui", ["plugin/shared"]],
  ["plugin/server", ["plugin/shared", "src/contract", "src/domain", "src/ownFiles"]],
  ["plugin/shared", ["src/contract", "src/domain", "src/engine", "src/ownFiles", "src/system"]],
  [
    "src/cli",
    [
      "src/contract",
      "src/domain",
      "src/engine",
      "src/errors",
      "src/ownFiles",
      "src/plan",
      "src/store",
      "src/strategy",
      "src/system",
      "src/text",
      "src/workflows",
    ],
  ],
  ["src/contract", ["src/domain", "src/engine"]],
  ["src/domain", ["src/engine", "src/text"]],
  [
    "src/engine",
    ["src/domain", "src/errors", "src/store", "src/strategy", "src/system", "src/text"],
  ],
  ["src/main", ["src/cli", "src/contract", "src/ownFiles"]],
  // The package's own files and version: a leaf, importing nothing of ours.
  ["src/ownFiles", []],
  ["src/plan", ["src/domain", "src/engine", "src/store", "src/system", "src/text"]],
  [
    "src/run",
    [
      "src/domain",
      "src/engine",
      "src/errors",
      "src/plan",
      "src/store",
      "src/strategy",
      "src/system",
    ],
  ],
  ["src/store", ["src/domain", "src/engine", "src/errors", "src/ownFiles"]],
  ["src/strategy", ["src/domain", "src/errors", "src/system"]],
  ["src/system", ["src/domain", "src/errors", "src/ownFiles"]],
  ["src/text", ["src/domain", "src/engine", "src/system"]],
  [
    "src/workflows",
    [
      "src/contract",
      "src/domain",
      "src/engine",
      "src/errors",
      "src/plan",
      "src/run",
      "src/store",
      "src/strategy",
      "src/system",
      "src/text",
    ],
  ],
]);

// Edges that may never be allowed: [from, to], `*` for any layer but the
// ones the third element spares.
const NEVER: ReadonlyArray<readonly [string, string, ReadonlyArray<string>]> = [
  ["*", "src/cli", ["src/main"]],
  ["*", "src/workflows", ["src/cli"]],
  ["src/domain", "src/store", []],
  ["src/domain", "src/system", []],
  ["src/domain", "src/run", []],
  ["src/domain", "src/plan", []],
  ["src/store", "src/system", []],
  ["plugin/gui", "plugin/server", []],
  ...[...ALLOWED.keys()]
    .filter((layer) => layer.startsWith("src/"))
    .map((layer) => ["plugin/gui", layer, []] as const),
];

const allowedEdges = [...ALLOWED].flatMap(([from, targets]) =>
  targets.map((to) => [from, to] as const),
);

const isNever = (from: string, to: string) =>
  NEVER.some(
    ([source, target, spared]) =>
      target === to && (source === from || (source === "*" && !spared.includes(from))),
  );

// The layer edges a module at `file` (relative to the repository) makes.
const edgesOf = (file: string, text: string): ReadonlyArray<readonly [string, string]> => {
  const from = layerOf(file);
  if (from === null) return [];
  return ts.preProcessFile(text, true, true).importedFiles.flatMap(({ fileName }) => {
    if (!fileName.startsWith(".")) return [];
    const target = relative(ROOT, resolve(ROOT, dirname(file), fileName))
      .split(sep)
      .join("/");
    const to = layerOf(target);
    return to === null || to === from ? [] : [[from, to] as const];
  });
};

const violations = (file: string, text: string): ReadonlyArray<string> =>
  edgesOf(file, text).flatMap(([from, to]) => {
    if (isNever(from, to)) return [`${file}: ${from} may never import ${to}`];
    if (ALLOWED.get(from)?.includes(to) === true) return [];
    return [`${file}: ${from} -> ${to} is a new dependency between layers`];
  });

const sources = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return [".ts", ".tsx"].includes(extname(entry.name)) ? [path] : [];
  });

describe("the layers", () => {
  test("import only what they are allowed to", () => {
    const found = ["src", "plugin/src"]
      .flatMap((dir) => sources(join(ROOT, dir)))
      .flatMap((path) => {
        const file = relative(ROOT, path).split(sep).join("/");
        return violations(file, readFileSync(path, "utf8"));
      });
    assert.deepEqual(
      found,
      [],
      "import through an allowed layer, or add the edge to ALLOWED on purpose",
    );
  });

  test("allow no edge that may never be", () => {
    const allowedNever = allowedEdges
      .filter(([from, to]) => isNever(from, to))
      .map(([from, to]) => `${from} -> ${to}`);
    assert.deepEqual(allowedNever, []);
  });

  test("refuse the domain reaching the store, a new edge, and the window reaching the CLI", () => {
    assert.deepEqual(violations("src/domain/x.ts", `import { Store } from "../store/Store.ts";`), [
      "src/domain/x.ts: src/domain may never import src/store",
    ]);
    assert.deepEqual(
      violations("src/strategy/x.ts", `import type { Step } from "../run/step.ts";`),
      ["src/strategy/x.ts: src/strategy -> src/run is a new dependency between layers"],
    );
    assert.deepEqual(
      violations("plugin/src/gui/x.ts", `import { Risk } from "../../../src/engine/action.ts";`),
      ["plugin/src/gui/x.ts: plugin/gui may never import src/engine"],
    );
    assert.deepEqual(violations("src/run/x.ts", `export { runCli } from "../cli/commands.ts";`), [
      "src/run/x.ts: src/run may never import src/cli",
    ]);
    assert.deepEqual(
      violations("src/engine/x.ts", `import { Step } from "../domain/step.ts";`),
      [],
    );
  });
});
