import { matchesGlob, relative, sep } from "node:path";
import type { Context, ESTree } from "@oxlint/plugins";

type Node = ESTree.Node;

// `Effect.try`, `attempt`, `Layer.provideMerge`; null for anything that is
// not a chain of plain names (a call result, a computed member).
export const dottedName = (node: Node): string | null => {
  if (node.type === "Identifier") return node.name;
  if (node.type !== "MemberExpression" || node.computed) return null;
  const object = dottedName(node.object);
  if (object === null || node.property.type !== "Identifier") return null;
  return `${object}.${node.property.name}`;
};

// The last name of a callee: `run` for `host.run(…)`, `exec` for `exec(…)`.
export const lastName = (node: Node): string | null => {
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression" && node.property.type === "Identifier") {
    return node.property.name;
  }
  return null;
};

export type FunctionNode = ESTree.Function | ESTree.ArrowFunctionExpression;

const isFunction = (node: Node): node is FunctionNode =>
  node.type === "FunctionDeclaration" ||
  node.type === "FunctionExpression" ||
  node.type === "ArrowFunctionExpression";

// The functions around `node`, innermost first.
export const enclosingFunctions = (node: Node): ReadonlyArray<FunctionNode> => {
  const found: Array<FunctionNode> = [];
  for (let at: Node | null = node.parent; at !== null; at = at.parent) {
    if (isFunction(at)) found.push(at);
  }
  return found;
};

// The file being linted, relative to the repository and with `/` separators.
export const repoFile = (context: Context): string =>
  relative(context.cwd, context.filename).split(sep).join("/");

export const matchesAny = (file: string, globs: ReadonlyArray<string>): boolean =>
  globs.some((glob) => matchesGlob(file, glob));

// The `globs` option of a rule configured as `["error", { "<key>": [...] }]`.
export const globsOption = (context: Context, key: string): ReadonlyArray<string> => {
  const [first] = context.options;
  if (typeof first !== "object" || first === null || !(key in first)) return [];
  const value: unknown = (first as Record<string, unknown>)[key];
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
};
