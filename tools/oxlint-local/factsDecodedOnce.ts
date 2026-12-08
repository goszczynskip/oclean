// A step's facts are decoded once, by decodeFacts (src/engine/effects.ts): it refuses a kind the
// driver does not declare and returns the facts typed. A driver that decoded them there and then
// again by hand (`decodeFacts(driver, action)`, then `Schema.decodeUnknownEffect(S)(action.facts)`)
// read them twice, and the two could disagree. Steps are named `action` or `proposal` in the drivers.
import { defineRule, type ESTree } from "@oxlint/plugins";
import { dottedName, lastName } from "./ast.ts";

const STEP_NAMES: ReadonlySet<string> = new Set(["action", "proposal"]);
const HELPERS: ReadonlySet<string> = new Set(["decodeFacts", "decodeFactsOption"]);

// `action.facts` or `proposal.facts`.
const isStepFacts = (node: ESTree.Node | undefined) =>
  node?.type === "MemberExpression" &&
  !node.computed &&
  node.property.type === "Identifier" &&
  node.property.name === "facts" &&
  node.object.type === "Identifier" &&
  STEP_NAMES.has(node.object.name);

// `Schema.decodeUnknownEffect(S)`, `Schema.decodeOption(S)`, …
const isSchemaDecoder = (node: ESTree.Node | null | undefined) =>
  node?.type === "CallExpression" &&
  (dottedName(node.callee)?.startsWith("Schema.decode") ?? false);

const isFunction = (node: ESTree.Node) =>
  node.type === "FunctionDeclaration" ||
  node.type === "FunctionExpression" ||
  node.type === "ArrowFunctionExpression";

// Where a call runs at most once per pass: the innermost branch around it (one arm of a
// conditional, an if or a case) or else its function; null at the top of the module.
const regionOf = (node: ESTree.Node): ESTree.Node | null => {
  for (let at: ESTree.Node = node; at.parent !== null; at = at.parent) {
    const parent = at.parent;
    if (isFunction(parent) || parent.type === "SwitchCase") return parent;
    const arm =
      (parent.type === "ConditionalExpression" || parent.type === "IfStatement") &&
      (parent.consequent === at || parent.alternate === at);
    if (arm) return at;
  }
  return null;
};

// What `const name = yield* decodeFacts(…)` binds: the decoded facts.
const isDecodeFactsCall = (node: ESTree.Node | null | undefined): boolean => {
  if (node === null || node === undefined) return false;
  if (node.type === "YieldExpression" || node.type === "AwaitExpression") {
    return isDecodeFactsCall(node.argument);
  }
  return node.type === "CallExpression" && HELPERS.has(lastName(node.callee) ?? "");
};

// The step a decodeFacts call decodes: its first identifier argument named like a step.
const stepOf = (node: ESTree.CallExpression): string | null => {
  const named = node.arguments.find(
    (argument) => argument.type === "Identifier" && STEP_NAMES.has(argument.name),
  );
  return named?.type === "Identifier" ? named.name : null;
};

export const factsDecodedOnce = defineRule({
  meta: {
    type: "problem",
    docs: { description: "A step's facts are decoded once, by decodeFacts." },
    messages: {
      byHand:
        "Decode a step's facts with decodeFacts(driver, action, Schema) (src/engine/effects.ts), which returns them typed; not by hand.",
      twice:
        "These facts were decoded already here: decode them once, with the schema you read, and use the result.",
      again:
        "These are facts decodeFacts returned already: give it the schema you read instead of decoding them again.",
    },
  },
  create: (context) => {
    // Names bound to a Schema decoder in this file (`const decode = Schema.decodeUnknownOption(S)`).
    const decoders = new Set<string>();
    // Names bound to what decodeFacts returned.
    const decoded = new Set<string>();
    const applied: Array<ESTree.CallExpression> = [];
    const seen = new Map<ESTree.Node | null, Set<string>>();
    const isDecoder = (callee: ESTree.Node) =>
      isSchemaDecoder(callee) || (callee.type === "Identifier" && decoders.has(callee.name));
    return {
      VariableDeclarator: (node) => {
        if (node.id.type !== "Identifier") return;
        if (isSchemaDecoder(node.init)) decoders.add(node.id.name);
        if (isDecodeFactsCall(node.init)) decoded.add(node.id.name);
      },
      CallExpression: (node) => {
        if (node.arguments.length > 0) applied.push(node);
        const step = stepOf(node);
        if (!HELPERS.has(lastName(node.callee) ?? "") || step === null) return;
        const region = regionOf(node);
        const steps = seen.get(region) ?? new Set<string>();
        if (steps.has(step)) context.report({ node, messageId: "twice" });
        seen.set(region, steps.add(step));
      },
      "Program:exit": () => {
        for (const node of applied.filter((one) => isDecoder(one.callee))) {
          const [first] = node.arguments;
          if (isStepFacts(first)) context.report({ node, messageId: "byHand" });
          if (first?.type === "Identifier" && decoded.has(first.name)) {
            context.report({ node, messageId: "again" });
          }
        }
      },
    };
  },
});
