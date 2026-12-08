// Class names are styling and change with it: scenarios find elements by role, label, text or a
// data attribute.
import { defineRule, type ESTree } from "@oxlint/plugins";
import { selectsByClass } from "./cssSelector.ts";
import { lastName } from "./ast.ts";

const SELECTING: ReadonlyArray<string> = [
  "querySelectorAll",
  "querySelector",
  "closest",
  "matches",
];
const TARGET_KEYS: ReadonlySet<string> = new Set(["selector", "within"]);
const QUOTES: ReadonlySet<string> = new Set(['"', "'", "`"]);

// The text of a string or a template, a placeholder standing for each
// interpolation; null for anything else.
const textOf = (node: ESTree.Node): string | null => {
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : null;
  if (node.type !== "TemplateLiteral") return null;
  return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join("x");
};

// The quoted first argument of every selecting call written in `code`.
const selectorsInCode = (code: string): ReadonlyArray<string> =>
  SELECTING.flatMap((name) => {
    const found: Array<string> = [];
    for (let at = code.indexOf(`${name}(`); at !== -1; at = code.indexOf(`${name}(`, at + 1)) {
      const open = at + name.length + 1;
      const quote = code[open];
      if (quote === undefined || !QUOTES.has(quote)) continue;
      const close = code.indexOf(quote, open + 1);
      if (close !== -1) found.push(code.slice(open + 1, close));
    }
    return found;
  });

const isTargetProperty = (node: ESTree.Node) => {
  const parent = node.parent;
  if (parent?.type !== "Property" || parent.value !== node) return false;
  const key = parent.key;
  return key.type === "Identifier" && TARGET_KEYS.has(key.name);
};

const isSelectingArgument = (node: ESTree.Node) => {
  const parent = node.parent;
  if (parent?.type !== "CallExpression" || parent.arguments[0] !== node) return false;
  const name = lastName(parent.callee);
  return name !== null && SELECTING.includes(name);
};

export const noClassSelector = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Scenarios find elements by role, label, text or data attribute." },
    messages: {
      byClass:
        "Find the element by its role, label, text or a data attribute, not by a class: `{{selector}}`.",
    },
  },
  create: (context) => {
    const check = (node: ESTree.Node) => {
      const text = textOf(node);
      if (text === null) return;
      const direct = isSelectingArgument(node) || isTargetProperty(node) ? [text] : [];
      const selector = [...direct, ...selectorsInCode(text)].find((candidate) =>
        selectsByClass(candidate),
      );
      if (selector !== undefined)
        context.report({ node, messageId: "byClass", data: { selector } });
    };
    return { Literal: check, TemplateLiteral: check };
  },
});
