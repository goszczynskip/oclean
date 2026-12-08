// What is known stays shown while it is read again, and what is missing gets a placeholder of its
// own size (plugin/src/gui/ui/Placeholder.tsx): a loader never takes the place of a panel, a
// screen or a list. The host's Loader is the design system's to place (as a Spinner, in an icon's
// box); everywhere else it is refused, imported or rendered.
import { defineRule, type ESTree } from "@oxlint/plugins";
import { matchesAny, repoFile } from "./ast.ts";

const DESIGN_SYSTEM = ["plugin/src/gui/ui/**"];
const LOADER = "Loader";

const isLoaderName = (node: ESTree.Node) => node.type === "JSXIdentifier" && node.name === LOADER;

export const noPanelLoader = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Placeholders where data is missing, never a loader in a view's place." },
    messages: {
      loader:
        "A loader in place of a view moves everything when the data comes: keep what is known shown, and put a placeholder of the missing value's size where it is missing (ui/Placeholder.tsx: Placeholder, FigurePlaceholder, PlaceholderRows, or Spinner for something acting).",
    },
  },
  create: (context) => {
    if (matchesAny(repoFile(context), DESIGN_SYSTEM)) return {};
    return {
      ImportSpecifier: (node) => {
        const imported = node.imported;
        const name = imported.type === "Identifier" ? imported.name : imported.value;
        if (name === LOADER) context.report({ node, messageId: "loader" });
      },
      JSXOpeningElement: (node) => {
        if (isLoaderName(node.name)) context.report({ node, messageId: "loader" });
      },
    };
  },
});
