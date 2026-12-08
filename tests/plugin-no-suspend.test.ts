// The plugin's window code never suspends: the host wraps a plugin's
// contributions in an error boundary only, so a suspended read (a resource, a
// lazy component) reaches the window's own Suspense around the routed screen,
// blanks the session and remounts it. oxlint refuses the named imports
// (no-restricted-imports); this reads every module's imports with the
// TypeScript parser and also refuses a namespace import of Solid, through
// which they would slip past the rule.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { test } from "vitest";
import ts from "typescript";

const ROOT = join(import.meta.dirname, "../plugin/src");

const SUSPENDING: ReadonlySet<string> = new Set(["createResource", "lazy"]);

const sources = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return [".ts", ".tsx"].includes(extname(entry.name)) ? [path] : [];
  });

// What a module imports from Solid that could suspend: `name`, or `* as name`.
const suspendingImports = (text: string, kind = ts.ScriptKind.TSX): ReadonlyArray<string> => {
  const file = ts.createSourceFile("module.tsx", text, ts.ScriptTarget.Latest, false, kind);
  return file.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      return [];
    }
    if (!statement.moduleSpecifier.text.startsWith("solid-js")) return [];
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined) return [];
    if (ts.isNamespaceImport(bindings)) return [`* as ${bindings.name.text}`];
    return bindings.elements
      .map((element) => (element.propertyName ?? element.name).text)
      .filter((name) => SUSPENDING.has(name));
  });
};

const importsOfFile = (path: string) =>
  suspendingImports(
    readFileSync(path, "utf8"),
    extname(path) === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

test("no window module imports from Solid what suspends", () => {
  const found = sources(ROOT).flatMap((path) =>
    importsOfFile(path).map((name) => `${relative(ROOT, path)}: ${name}`),
  );
  assert.deepEqual(found, []);
});

test("the guard finds a resource however it is imported", () => {
  assert.deepEqual(suspendingImports(`import { createResource } from "solid-js";`), [
    "createResource",
  ]);
  assert.deepEqual(suspendingImports(`import { lazy as later, For } from "solid-js";`), ["lazy"]);
  assert.deepEqual(suspendingImports(`import * as Solid from "solid-js";`), ["* as Solid"]);
  assert.deepEqual(
    suspendingImports(`import { createSignal } from "solid-js";\nconst lazy = 1;`),
    [],
  );
});

test("the guard reads the modules it guards", () => {
  const names = new Set(sources(ROOT).map((path) => relative(ROOT, path)));
  assert.ok(names.has(join("gui", "disk", "DiskPanel.tsx")));
  assert.ok(names.has(join("gui", "disk", "tree", "TreeRow.tsx")));
});
