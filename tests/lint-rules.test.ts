// The repository's own oxlint rules (tools/oxlint-local), each with code it
// lets through and code it refuses. That every rule is on, and where, is
// tests/lint-policy.test.ts.
import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { factsDecodedOnce } from "../tools/oxlint-local/factsDecodedOnce.ts";
import { jsonParseDecoded } from "../tools/oxlint-local/jsonParseDecoded.ts";
import { noClassSelector } from "../tools/oxlint-local/noClassSelector.ts";
import { noGlobRegex } from "../tools/oxlint-local/noGlobRegex.ts";
import { noPanelLoader } from "../tools/oxlint-local/noPanelLoader.ts";
import { provideOnlyInRoot } from "../tools/oxlint-local/provideOnlyInRoot.ts";
import { pureModule } from "../tools/oxlint-local/pureModule.ts";
import { throwOnlyInAttempt } from "../tools/oxlint-local/throwOnlyInAttempt.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const ROOT = join(import.meta.dirname, "..");
const tester = new RuleTester({
  cwd: ROOT,
  languageOptions: { sourceType: "module", parserOptions: { lang: "ts" } },
});
const at = (file: string) => join(ROOT, file);

tester.run("json-parse-decoded", jsonParseDecoded, {
  valid: [
    "const read = Schema.decodeUnknownEffect(Schema.fromJsonString(Config));",
    "const text = JSON.stringify(value);",
    "function* read() { const out = (yield* exec(argv)).stdout; }",
  ],
  invalid: [
    { code: "const config = JSON.parse(text) as Config;", errors: [{ messageId: "parse" }] },
    { code: "const value: unknown = JSON.parse(text);", errors: [{ messageId: "parse" }] },
    {
      code: "function* read() { const info = (yield* exec(argv)) as Info; }",
      errors: [{ messageId: "cast" }],
    },
    {
      code: "const info = (await host.run(argv)).stdout as string;",
      errors: [{ messageId: "cast" }],
    },
  ],
});

tester.run("throw-only-in-attempt", throwOnlyInAttempt, {
  valid: [
    `attempt("open", () => { throw new Error("x"); });`,
    `Effect.try({ try: () => { throw new Error("x"); }, catch: (e) => new Failed() });`,
    `Effect.tryPromise({ try: () => run().then(() => { throw cause; }), catch: f });`,
    `const visit = async () => { if (over) throw new OverBudget(); };`,
    `async function load() { throw new JobFailed("gone"); }`,
  ],
  invalid: [
    {
      code: `const program = Effect.gen(function* () { throw new Error("x"); });`,
      errors: [{ messageId: "throw" }],
    },
    {
      code: `const program = Effect.sync(() => { throw new Error("x"); });`,
      errors: [{ messageId: "throw" }],
    },
    { code: `const check = (n) => { if (n < 0) throw new Error("x"); };`, errors: 1 },
    {
      code: `attempt("x", () => Effect.gen(function* () { throw new Error("x"); }));`,
      errors: [{ messageId: "throw" }],
    },
    { code: `throw new Error("at the top");`, errors: 1 },
  ],
});

const rootOnly = [{ allow: ["src/cli/layers.ts", "src/main.ts", "tests/**"] }];
tester.run("provide-only-in-root", provideOnlyInRoot, {
  valid: [
    {
      code: "program.pipe(Effect.provide(layer));",
      filename: at("src/cli/layers.ts"),
      options: rootOnly,
    },
    { code: "Layer.mergeAll(a, b);", filename: at("tests/x.test.ts"), options: rootOnly },
    {
      code: "inner.pipe(Effect.provideContext(context));",
      filename: at("src/plan/x.ts"),
      options: rootOnly,
    },
  ],
  invalid: [
    {
      code: "program.pipe(Effect.provide(Store.layer(file)));",
      filename: at("src/workflows/x.ts"),
      options: rootOnly,
      errors: [{ messageId: "compose" }],
    },
    {
      code: "const live = Layer.provideMerge(a, b);",
      filename: at("src/engine/x.ts"),
      options: rootOnly,
      errors: 1,
    },
  ],
});

tester.run("no-glob-regex", noGlobRegex, {
  valid: [
    String.raw`const word = /^[a-z]+$/u;`,
    String.raw`const word = new RegExp("^[a-z]+$", "u");`,
    "const hit = matchesGlob(path, glob);",
    String.raw`const flat = text.replace(/\s+/g, " ");`,
  ],
  invalid: [
    {
      code: String.raw`const re = new RegExp("^" + glob.replace(/\*/g, ".*") + "$");`,
      errors: [{ messageId: "computed" }, { messageId: "translate" }],
    },
    { code: `const source = glob.replaceAll("**", ".*");`, errors: [{ messageId: "translate" }] },
    { code: "const re = RegExp(pattern);", errors: [{ messageId: "computed" }] },
  ],
});

const tsx = { parserOptions: { lang: "tsx" as const } };

tester.run("no-panel-loader", noPanelLoader, {
  valid: [
    {
      code: `const Shown = () => <Show when={view()} fallback={<PlaceholderRows count={4} label="x" />}>{body}</Show>;`,
      filename: at("plugin/src/gui/Review.tsx"),
      languageOptions: tsx,
    },
    {
      code: `import { Loader } from "./host.tsx";\nexport const Spinner = () => <span><Loader size="small" /></span>;`,
      filename: at("plugin/src/gui/ui/Placeholder.tsx"),
      languageOptions: tsx,
    },
  ],
  invalid: [
    {
      code: `const Panel = () => <Show when={ready()} fallback={<Loader />}>{body}</Show>;`,
      filename: at("plugin/src/gui/disk/DiskPanel.tsx"),
      languageOptions: tsx,
      errors: [{ messageId: "loader" }],
    },
    {
      code: `import { Button, Loader } from "../ui/host.tsx";`,
      filename: at("plugin/src/gui/disk/RunBar.tsx"),
      languageOptions: tsx,
      errors: [{ messageId: "loader" }],
    },
  ],
});

tester.run("no-class-selector", noClassSelector, {
  valid: [
    `document.querySelector('[aria-label="Categories"] > li');`,
    `row.closest("li");`,
    `await click(page, { selector: "footer button", text: "Clean" });`,
    "await page.eval(`document.querySelector('button[aria-label=\"Show ${name}\"]')`);",
    `const label = "Free 1.5 GB of 3.2 GB";`,
  ],
  invalid: [
    { code: `document.querySelector(".mc-strip-button");`, errors: [{ messageId: "byClass" }] },
    { code: `await click(page, { selector: "footer .primary" });`, errors: 1 },
    { code: "await page.eval(`document.querySelectorAll('li.row')`);", errors: 1 },
    { code: `row.matches('[class~="active"]');`, errors: 1 },
  ],
});

const pure = [{ modules: ["src/engine/stops.ts"], impure: ["node:fs", "src/system/**"] }];
tester.run("pure-module", pureModule, {
  valid: [
    {
      code: `import { Schema } from "effect";`,
      filename: at("src/engine/stops.ts"),
      options: pure,
    },
    {
      code: `import type { Place } from "../system/Place.ts";`,
      filename: at("src/engine/stops.ts"),
      options: pure,
    },
    {
      code: `import { readFileSync } from "node:fs";`,
      filename: at("src/engine/x.ts"),
      options: pure,
    },
  ],
  invalid: [
    {
      code: `import { readFileSync } from "node:fs";`,
      filename: at("src/engine/stops.ts"),
      options: pure,
      errors: [{ messageId: "impure" }],
    },
    {
      code: `import { exec } from "../system/exec.ts";`,
      filename: at("src/engine/stops.ts"),
      options: pure,
      errors: 1,
    },
  ],
});

tester.run("facts-decoded-once", factsDecodedOnce, {
  valid: [
    "function* recheck(action) { const facts = yield* decodeFacts(driver, action, UsedFacts); }",
    "const recheckOf = (action) => cleanup ? decodeFacts(d, action, CleanupFacts) : decodeFacts(d, action);",
    "const label = (action) => decodeFactsOption(action, ModelFacts);",
    "const root = Schema.decodeUnknownOption(RootFacts)(spec.facts);",
  ],
  invalid: [
    {
      code: "function* recheck(action) { yield* decodeFacts(driver, action); const facts = yield* Schema.decodeUnknownEffect(UsedFacts)(action.facts); }",
      errors: [{ messageId: "byHand" }],
    },
    {
      code: "function* verify(action) { const facts = yield* decodeFacts(driver, action); const planned = Schema.decodeUnknownOption(CleanupFacts)(facts); }",
      errors: [{ messageId: "again" }],
    },
    {
      code: "const decode = Schema.decodeUnknownOption(IgnoredFacts); const read = (action) => decode(action.facts);",
      errors: [{ messageId: "byHand" }],
    },
    {
      code: "function* recheck(action) { yield* decodeFacts(driver, action); const facts = yield* decodeFacts(driver, action, UsedFacts); }",
      errors: [{ messageId: "twice" }],
    },
  ],
});
