// A pure module computes from its arguments: it touches no file, process or database.
import { dirname, relative, resolve, sep } from "node:path";
import { type Context, defineRule } from "@oxlint/plugins";
import { globsOption, matchesAny, repoFile } from "./ast.ts";

// What `source` names: the package, or the repository file it resolves to.
const importedAs = (context: Context, source: string) => {
  if (!source.startsWith(".")) return source;
  const target = resolve(dirname(context.filename), source);
  return relative(context.cwd, target).split(sep).join("/");
};

const stringList = { type: "array", items: { type: "string" } } as const;

export const pureModule = defineRule({
  meta: {
    type: "problem",
    docs: { description: "A pure module imports nothing that reaches the machine." },
    messages: {
      impure:
        "This module is listed as pure in .oxlintrc.json (local/pure-module); it may not import {{source}}. Take what it needs as an argument, or move the effect out.",
    },
    schema: [
      {
        type: "object",
        properties: { modules: stringList, impure: stringList },
        additionalProperties: false,
      },
    ],
  },
  create: (context) => {
    if (!matchesAny(repoFile(context), globsOption(context, "modules"))) return {};
    const impure = globsOption(context, "impure");
    return {
      ImportDeclaration: (node) => {
        if (node.importKind === "type") return;
        const source = node.source.value;
        if (matchesAny(importedAs(context, source), impure)) {
          context.report({ node, messageId: "impure", data: { source } });
        }
      },
    };
  },
});
