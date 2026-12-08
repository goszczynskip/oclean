// Text that crosses a boundary is decoded by a Schema, never parsed and cast.
import { defineRule, type ESTree } from "@oxlint/plugins";
import { dottedName, lastName } from "./ast.ts";

const COMMANDS: ReadonlySet<string> = new Set(["exec", "execOutput", "run"]);

// The expression a cast applies to, under `await`, `yield*`, parentheses and
// a member read such as `.stdout`.
const castSubject = (node: ESTree.Expression): ESTree.Expression => {
  if (node.type === "AwaitExpression") return castSubject(node.argument);
  if (node.type === "YieldExpression" && node.argument !== null) return castSubject(node.argument);
  if (node.type === "ParenthesizedExpression") return castSubject(node.expression);
  if (node.type === "MemberExpression") return castSubject(node.object);
  return node;
};

const isCommandCall = (node: ESTree.Expression) => {
  if (node.type !== "CallExpression") return false;
  const name = lastName(node.callee);
  return name !== null && COMMANDS.has(name);
};

export const jsonParseDecoded = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Boundary input is decoded by a Schema, not parsed and cast." },
    messages: {
      parse:
        "Decode JSON with a Schema: Schema.decodeUnknownEffect(Schema.fromJsonString(S)), not JSON.parse.",
      cast: "Decode what a command printed with a Schema instead of casting it with `as`.",
    },
  },
  create: (context) => ({
    CallExpression: (node) => {
      if (dottedName(node.callee) === "JSON.parse") context.report({ node, messageId: "parse" });
    },
    TSAsExpression: (node) => {
      if (isCommandCall(castSubject(node.expression))) context.report({ node, messageId: "cast" });
    },
  }),
});
