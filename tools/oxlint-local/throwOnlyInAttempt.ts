// Failures travel in Effect's error channel as tagged errors: a `throw` anywhere but inside a
// callback that maps it there (`attempt`, `Effect.try`, `Effect.tryPromise`, `Effect.promise`, an
// async function) would be a defect, not a failure.
import { defineRule, type ESTree } from "@oxlint/plugins";
import { dottedName, enclosingFunctions, type FunctionNode } from "./ast.ts";

const MAPPERS: ReadonlySet<string> = new Set([
  "attempt",
  "Effect.try",
  "Effect.tryPromise",
  "Effect.promise",
]);

// The call a function is an argument of, directly or as a property of an
// options object (`Effect.try({ try: () => … })`).
const callOf = (fn: FunctionNode): ESTree.CallExpression | null => {
  const parent = fn.parent;
  if (parent.type === "CallExpression") return parent.arguments.includes(fn) ? parent : null;
  if (parent.type !== "Property" || parent.value !== fn) return null;
  const options = parent.parent;
  return options.parent?.type === "CallExpression" ? options.parent : null;
};

const mapsThrows = (fn: FunctionNode) => {
  if (fn.async) return true;
  const call = callOf(fn);
  if (call === null) return false;
  const name = dottedName(call.callee);
  return name !== null && MAPPERS.has(name);
};

// Innermost first: a generator (an `Effect.gen` body) between the throw and
// a mapper still turns it into a defect.
const allowedAt = (node: ESTree.ThrowStatement) => {
  for (const fn of enclosingFunctions(node)) {
    if (fn.generator) return false;
    if (mapsThrows(fn)) return true;
  }
  return false;
};

export const throwOnlyInAttempt = defineRule({
  meta: {
    type: "problem",
    docs: { description: "A throw only where an attempt or a promise maps it to a failure." },
    messages: {
      throw:
        "Fail with a Data.TaggedError in the error channel; a throw belongs only inside attempt, Effect.try, Effect.tryPromise, Effect.promise or an async function.",
    },
  },
  create: (context) => ({
    ThrowStatement: (node) => {
      if (!allowedAt(node)) context.report({ node, messageId: "throw" });
    },
  }),
});
