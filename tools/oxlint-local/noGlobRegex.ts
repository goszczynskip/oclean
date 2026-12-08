// Globs are matched with `path.matchesGlob`, not translated into regular expressions by hand.
import { defineRule, type ESTree } from "@oxlint/plugins";
import { lastName } from "./ast.ts";

const GLOB_TOKENS: ReadonlySet<string> = new Set(["*", "**", "?"]);
const ESCAPED_GLOB_TOKENS: ReadonlySet<string> = new Set(["\\*", "\\*\\*", "\\?", "\\*+"]);

const isLiteralText = (node: ESTree.Node | undefined) =>
  node === undefined ||
  node.type === "Literal" ||
  (node.type === "TemplateLiteral" && node.expressions.length === 0);

const isGlobToken = (node: ESTree.Node | undefined) => {
  if (node?.type !== "Literal") return false;
  if (typeof node.value === "string") return GLOB_TOKENS.has(node.value);
  return "regex" in node && node.regex !== undefined && ESCAPED_GLOB_TOKENS.has(node.regex.pattern);
};

const isRegExpConstructor = (callee: ESTree.Node) =>
  callee.type === "Identifier" && callee.name === "RegExp";

export const noGlobRegex = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Globs are matched with path.matchesGlob, not hand-made regexes." },
    messages: {
      computed:
        "A RegExp built at run time is a hand-rolled parser; match globs with path.matchesGlob and structured text with Schema.",
      translate: "This translates a glob into a regex; match it with path.matchesGlob instead.",
    },
  },
  create: (context) => {
    const checkConstructor = (node: ESTree.CallExpression | ESTree.NewExpression) => {
      if (isRegExpConstructor(node.callee) && !isLiteralText(node.arguments[0])) {
        context.report({ node, messageId: "computed" });
      }
    };
    return {
      NewExpression: checkConstructor,
      CallExpression: (node) => {
        checkConstructor(node);
        const name = lastName(node.callee);
        if ((name === "replace" || name === "replaceAll") && isGlobToken(node.arguments[0])) {
          context.report({ node, messageId: "translate" });
        }
      },
    };
  },
});
