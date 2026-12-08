// Services are composed with layers in one place. Re-providing a captured context
// (`Effect.provideContext`) is not composition and stays allowed.
import { defineRule } from "@oxlint/plugins";
import { dottedName, globsOption, matchesAny, repoFile } from "./ast.ts";

const COMPOSING: ReadonlySet<string> = new Set([
  "Effect.provide",
  "Layer.provide",
  "Layer.provideMerge",
  "Layer.merge",
  "Layer.mergeAll",
]);

export const provideOnlyInRoot = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Layers are composed only at the composition root." },
    messages: {
      compose:
        "{{name}} composes services; do it in src/cli/layers.ts (or another file the rule's `allow` lists) and depend on the service here.",
    },
    schema: [
      {
        type: "object",
        properties: { allow: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
  },
  create: (context) => {
    if (matchesAny(repoFile(context), globsOption(context, "allow"))) return {};
    return {
      MemberExpression: (node) => {
        const name = dottedName(node);
        if (name !== null && COMPOSING.has(name)) {
          context.report({ node, messageId: "compose", data: { name } });
        }
      },
    };
  },
});
