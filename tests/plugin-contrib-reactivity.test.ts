// What the plugin contributes once (a menu item, a command, a panel, a slot
// such as the bottom strip, the settings page) never reads the routed session
// or the layout while it renders: the host re-runs a contribution whenever
// something it read changes, so such a read re-runs it on every session
// switch. Reads where the owner acts (a `run`, an `on…` handler, a promise's
// continuation) are not tracked and stay allowed, and so does a panel's own
// `list`, which the host calls per session. Read with the TypeScript checker:
// from each `ctx.add(Kind, …)`, through every component and helper of the
// plugin it calls, to the reads themselves.
import assert from "node:assert/strict";
import { join, relative } from "node:path";
import { describe, test } from "vitest";
import ts from "typescript";

const ROOT = join(import.meta.dirname, "..");
const PLUGIN = join(ROOT, "plugin");

const KINDS: ReadonlySet<string> = new Set([
  "MenuItem",
  "Command",
  "Panel",
  "Slot",
  "SettingsPage",
]);

// `<receiver>.<read>` that follows the routed session or the layout.
const ROUTED_READS: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
  ["sessions", new Set(["current", "list"])],
  ["screen", new Set(["current"])],
  ["layout", new Set(["state", "narrow", "ready"])],
];

// Properties and attributes whose function runs when the owner acts, or per
// session by design, not while the contribution renders.
const isUntrackedName = (name: string) =>
  name === "run" || name === "list" || /^on[A-Z]/u.test(name);
const UNTRACKED_CALLS: ReadonlySet<string> = new Set(["then", "catch", "finally"]);

const nameOf = (node: ts.PropertyName | ts.JsxAttributeName) =>
  ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : null;

const isUntracked = (node: ts.Node) => {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
    const name = nameOf(parent.name);
    return name !== null && isUntrackedName(name);
  }
  if (ts.isMethodDeclaration(node)) {
    const name = nameOf(node.name);
    return name !== null && isUntrackedName(name);
  }
  if (ts.isJsxAttribute(node)) {
    const name = nameOf(node.name);
    return name !== null && isUntrackedName(name);
  }
  if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)) {
    return (
      parent.arguments.includes(node as ts.Expression) &&
      UNTRACKED_CALLS.has(parent.expression.name.text)
    );
  }
  return false;
};

const routedRead = (node: ts.Node): string | null => {
  if (!ts.isPropertyAccessExpression(node)) return null;
  const receiver = node.expression;
  const name = ts.isPropertyAccessExpression(receiver)
    ? receiver.name.text
    : ts.isIdentifier(receiver)
      ? receiver.text
      : null;
  const hit = ROUTED_READS.some(([on, reads]) => on === name && reads.has(node.name.text));
  return hit ? node.getText() : null;
};

const isLocal = (file: ts.SourceFile, within: string) =>
  !file.isDeclarationFile && file.fileName.startsWith(within);

// A function with a name (declared, or held in a variable) runs where it is
// called or rendered, which `follow` walks; not where it is defined.
const isNamedFunction = (node: ts.Node) =>
  ts.isFunctionDeclaration(node) ||
  ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent));

// The name a declaration introduces, as opposed to a reference to it.
const isDeclaredName = (identifier: ts.Identifier) => {
  const parent = identifier.parent;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isPropertyAccessExpression(parent))
    return false;
  return "name" in parent && parent.name === identifier;
};

// What a declaration runs when called or rendered, if it is the plugin's own.
const bodyOf = (declaration: ts.Declaration): ts.Node | null => {
  if (ts.isFunctionDeclaration(declaration)) return declaration.body ?? null;
  if (ts.isVariableDeclaration(declaration)) {
    const init = declaration.initializer;
    if (init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)))
      return init;
  }
  return null;
};

interface Found {
  readonly contribution: string;
  readonly read: string;
}

const where = (node: ts.Node, root: string) => {
  const file = node.getSourceFile();
  const { line } = file.getLineAndCharacterOfPosition(node.getStart());
  return `${relative(root, file.fileName)}:${line + 1}`;
};

// The routed reads each contribution in `program` makes while it renders.
const routedReadsIn = (program: ts.Program, within: string, root: string): ReadonlyArray<Found> => {
  const checker = program.getTypeChecker();
  const resolved = (identifier: ts.Identifier) => {
    const symbol = checker.getSymbolAtLocation(identifier);
    if (symbol === undefined) return [];
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return (target.declarations ?? []).filter((declaration) =>
      isLocal(declaration.getSourceFile(), within),
    );
  };

  const readsFrom = (start: ts.Node): ReadonlyArray<string> => {
    const reads: Array<string> = [];
    const visited = new Set<ts.Node>();
    const visit = (node: ts.Node, body: ts.Node): void => {
      if (isUntracked(node) || (node !== body && isNamedFunction(node))) return;
      const read = routedRead(node);
      if (read !== null) reads.push(`${read} at ${where(node, root)}`);
      if (ts.isIdentifier(node) && !isDeclaredName(node)) follow(node);
      ts.forEachChild(node, (child) => visit(child, body));
    };
    const follow = (identifier: ts.Identifier) => {
      for (const declaration of resolved(identifier)) {
        const body = bodyOf(declaration);
        if (body !== null && !visited.has(body)) {
          visited.add(body);
          visit(body, body);
        }
      }
    };
    visited.add(start);
    visit(start, start);
    return reads;
  };

  const contributions = program
    .getSourceFiles()
    .filter((file) => isLocal(file, within))
    .flatMap((file) => {
      const calls: Array<ts.CallExpression> = [];
      const collect = (node: ts.Node): void => {
        if (isContribution(node)) calls.push(node);
        ts.forEachChild(node, collect);
      };
      collect(file);
      return calls;
    });

  return contributions.flatMap((call) => {
    const spec = call.arguments[1];
    if (spec === undefined) return [];
    const contribution = `${call.arguments[0]?.getText() ?? "?"} at ${where(call, root)}`;
    return readsFrom(spec).map((read) => ({ contribution, read }));
  });
};

const isContribution = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "add" &&
  node.arguments.length === 2 &&
  node.arguments[0] !== undefined &&
  ts.isIdentifier(node.arguments[0]) &&
  KINDS.has(node.arguments[0].text);

const pluginProgram = () => {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(PLUGIN, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  );
  if (config === undefined) throw new Error("plugin/tsconfig.json did not parse");
  return ts.createProgram(config.fileNames, { ...config.options, noEmit: true });
};

// A program over files held in memory, for the refusals below.
const memoryProgram = (files: Readonly<Record<string, string>>) => {
  const options: ts.CompilerOptions = {
    jsx: ts.JsxEmit.Preserve,
    noLib: true,
    types: [],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    noEmit: true,
  };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    getSourceFile: (name, language) => {
      const text = files[name];
      return text === undefined ? undefined : ts.createSourceFile(name, text, language, true);
    },
    fileExists: (name) => name in files,
    directoryExists: () => true,
    realpath: (name) => name,
    readFile: (name) => files[name],
    getCurrentDirectory: () => "/mem",
  };
  return ts.createProgram(Object.keys(files), options, host);
};

describe("one-off contributions", () => {
  test("never read the routed session or the layout while they render", { timeout: 60_000 }, () => {
    const found = routedReadsIn(pluginProgram(), join(PLUGIN, "src"), ROOT);
    assert.deepEqual(found, []);
  });

  test("refuse a menu item that reads the routed session, however deep", () => {
    const program = memoryProgram({
      "/mem/badge.ts": `export const badge = (ctx) => ctx.sessions.current()?.id ?? "none";\n`,
      "/mem/gui.tsx": [
        `import { badge } from "./badge.ts";`,
        `const Strip = (props) => <span>{props.ctx.layout.narrow() ? "" : "Disk"}</span>;`,
        `export const setup = (ctx) => {`,
        `  ctx.add(MenuItem, () => ({ id: "disk", title: badge(ctx), run: () => ctx.sessions.current() }));`,
        `  ctx.add(Slot, { at: "window.bottom", render: () => <Strip ctx={ctx} /> });`,
        `  ctx.add(Panel, { id: "disk", list: (input) => ctx.sessions.list(), render: () => <div onClick={() => ctx.layout.state("x")} /> });`,
        `  ctx.add(Command, () => ({ id: "start", run: () => start().then(() => ctx.sessions.current()) }));`,
        `};`,
      ].join("\n"),
    });
    assert.deepEqual(routedReadsIn(program, "/mem/", "/mem"), [
      { contribution: "MenuItem at gui.tsx:4", read: "ctx.sessions.current at badge.ts:1" },
      { contribution: "Slot at gui.tsx:5", read: "props.ctx.layout.narrow at gui.tsx:2" },
    ]);
  });
});
