// The lint policy is frozen: the caps in .oxlintrc.json keep their values,
// only tests and the end-to-end scenarios get longer functions and files,
// every local rule is on where it belongs, and a rule is disabled in the
// code only where the allowlist below says why. `pnpm lint` also reports a
// disable directive that suppresses nothing. Raising a cap or adding a
// directive is a change to this file, made on purpose.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, matchesGlob, relative } from "node:path";
import { describe, test } from "vitest";
import ts from "typescript";
import { Schema } from "effect";
import localPlugin from "../tools/oxlint-local/plugin.ts";

const ROOT = join(import.meta.dirname, "..");

const Severity = Schema.Union([
  Schema.Literal("error"),
  Schema.Literal("warn"),
  Schema.Literal("off"),
]);
const RuleSetting = Schema.Union([
  Severity,
  Schema.Tuple([Severity]),
  Schema.Array(Schema.Unknown),
]);
const Rules = Schema.Record(Schema.String, RuleSetting);
const Override = Schema.Struct({
  files: Schema.Array(Schema.String),
  rules: Schema.optional(Rules),
});
const OxlintConfig = Schema.Struct({
  jsPlugins: Schema.Array(Schema.String),
  rules: Rules,
  overrides: Schema.Array(Override),
});
type Config = typeof OxlintConfig.Type;

const readConfig = () =>
  Schema.decodeUnknownSync(Schema.fromJsonString(OxlintConfig))(
    readFileSync(join(ROOT, ".oxlintrc.json"), "utf8"),
  );

// The caps, everywhere but tests and scenarios.
const CAPS: Readonly<Record<string, unknown>> = {
  "complexity/complexity": ["error", { cognitive: 15, cyclomatic: 999 }],
  "eslint/max-depth": ["error", { max: 3 }],
  "eslint/max-nested-callbacks": ["error", { max: 3 }],
  "eslint/max-params": ["error", { max: 4 }],
  "eslint/max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
  "eslint/max-lines": ["error", { max: 300, skipBlankLines: true, skipComments: true }],
  "typescript/no-explicit-any": "error",
};

// Tests and scenarios: longer functions and files, nothing else relaxed.
const TEST_FILES = ["tests/**/*.ts", "e2e/scenarios/**/*.test.ts"];
const TEST_CAPS: Readonly<Record<string, unknown>> = {
  "eslint/max-lines-per-function": [
    "error",
    { max: 200, skipBlankLines: true, skipComments: true },
  ],
  "eslint/max-lines": ["error", { max: 500, skipBlankLines: true, skipComments: true }],
};

// Where each local rule is on.
const PRODUCTION = ["src/**/*.ts", "plugin/src/**/*.ts", "plugin/src/**/*.tsx"];
const SCENARIOS = ["e2e/scenarios/**/*.ts", "e2e/support/**/*.ts"];
const DRIVERS = ["src/engine/drivers/**/*.ts"];
const LOCAL_SCOPES: Readonly<Record<string, ReadonlyArray<string>>> = {
  "local/json-parse-decoded": PRODUCTION,
  "local/throw-only-in-attempt": PRODUCTION,
  "local/no-glob-regex": PRODUCTION,
  "local/no-panel-loader": PRODUCTION,
  "local/provide-only-in-root": PRODUCTION,
  "local/pure-module": PRODUCTION,
  "local/no-class-selector": SCENARIOS,
  "local/facts-decoded-once": DRIVERS,
};
const ROOT_FILES = ["src/cli/layers.ts", "src/cli/shared.ts", "src/main.ts"];

const severityOf = (setting: unknown) => (Array.isArray(setting) ? setting[0] : setting);

// What breaks the frozen policy in `config`, one line each.
const policyViolations = (config: Config): ReadonlyArray<string> => {
  const caps = Object.entries(CAPS)
    .filter(([rule, value]) => !isDeepEqual(config.rules[rule], value))
    .map(([rule]) => `${rule} is not ${JSON.stringify(CAPS[rule])}`);
  const overrides = config.overrides.flatMap((override) => overrideViolations(override));
  const local = Object.entries(LOCAL_SCOPES).flatMap(([rule, files]) => {
    const on = config.overrides.some(
      (override) =>
        isDeepEqual(override.files, files) && severityOf(override.rules?.[rule]) === "error",
    );
    return on ? [] : [`${rule} is not an error for ${files.join(", ")}`];
  });
  const plugins = config.jsPlugins.includes("./tools/oxlint-local/plugin.ts")
    ? []
    : ["the local plugin is not loaded"];
  return [...caps, ...overrides, ...local, ...plugins];
};

// An override may relax caps only for tests, and may only turn local rules on.
const overrideViolations = (override: Config["overrides"][number]): ReadonlyArray<string> =>
  Object.entries(override.rules ?? {}).flatMap(([rule, setting]) => {
    if (rule in CAPS) {
      const allowed =
        isDeepEqual(override.files, TEST_FILES) && isDeepEqual(TEST_CAPS[rule], setting);
      return allowed ? [] : [`${override.files.join(", ")} changes ${rule}`];
    }
    if (rule.startsWith("local/") && severityOf(setting) !== "error") {
      return [`${override.files.join(", ")} turns ${rule} ${String(severityOf(setting))}`];
    }
    return [];
  });

const isDeepEqual = (left: unknown, right: unknown) => {
  try {
    assert.deepStrictEqual(left, right);
    return true;
  } catch {
    return false;
  }
};

// The disable directives allowed, by rule: where, and the reason they give.
const DIRECTIVES: ReadonlyArray<{ rule: string; files: ReadonlyArray<string>; reason: string }> = [
  { rule: "no-redeclare", files: ["**"], reason: "a schema and its type share one name" },
  { rule: "max-classes-per-file", files: ["src/errors.ts"], reason: "one small class per failure" },
  {
    rule: "effecttsgo/strict-effect-provide",
    files: ["src/main.ts", "src/cli/shared.ts", "scripts/**", "tests/**"],
    reason: "entry point",
  },
  {
    rule: "effecttsgo/any-unknown-in-error-context",
    files: ["plugin/src/server.ts", "plugin/src/server/opencode.ts"],
    reason: "unknown",
  },
];

interface Directive {
  readonly rules: ReadonlyArray<string>;
  readonly reason: string;
}

const DIRECTIVE = /^\s*(?:ox|es)lint-disable(?:-next-line|-line)?\b/u;

// The disable directives in `text`, read from its comments by the
// TypeScript parser (so a string that looks like one is not).
const directivesOf = (text: string, kind: ts.ScriptKind): ReadonlyArray<Directive> => {
  const file = ts.createSourceFile("x.tsx", text, ts.ScriptTarget.Latest, true, kind);
  const seen = new Map<number, string>();
  const collect = (node: ts.Node) => {
    const ranges = [
      ...(ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []),
      ...(ts.getTrailingCommentRanges(text, node.getEnd()) ?? []),
    ];
    for (const range of ranges) seen.set(range.pos, text.slice(range.pos + 2, range.end));
    ts.forEachChild(node, collect);
  };
  collect(file);
  collect(file.endOfFileToken);
  return [...seen.values()].flatMap((comment) => {
    const body = comment.replace(/\*\/$/u, "");
    const head = DIRECTIVE.exec(body);
    if (head === null) return [];
    const [names = "", reason = ""] = body.slice(head[0].length).split(" -- ");
    const rules = names
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "");
    return [{ rules, reason: reason.trim() }];
  });
};

const isAllowedDirective = (file: string, rule: string, reason: string) =>
  DIRECTIVES.some(
    (entry) =>
      entry.rule === rule &&
      entry.files.some((glob) => matchesGlob(file, glob)) &&
      reason.includes(entry.reason),
  );

const directiveViolations = (file: string, text: string): ReadonlyArray<string> => {
  const kind = extname(file) === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return directivesOf(text, kind).flatMap((directive) => {
    if (directive.rules.length === 0) return [`${file}: disables every rule`];
    return directive.rules
      .filter((rule) => !isAllowedDirective(file, rule, directive.reason))
      .map((rule) => `${file}: disables ${rule} (${directive.reason || "no reason"})`);
  });
};

const SOURCE_DIRS = ["src", "plugin/src", "tests", "e2e", "scripts", "tools"];
const sources = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return [".ts", ".tsx"].includes(extname(entry.name)) ? [path] : [];
  });

describe("the lint policy", () => {
  test("holds in .oxlintrc.json", () => {
    assert.deepEqual(policyViolations(readConfig()), []);
  });

  test("every local rule is configured, and only the composition root composes layers", () => {
    const config = readConfig();
    assert.deepEqual(
      Object.keys(localPlugin.rules)
        .map((name) => `local/${name}`)
        .toSorted(),
      Object.keys(LOCAL_SCOPES).toSorted(),
    );
    const provide = config.overrides.find(
      (override) => override.rules?.["local/provide-only-in-root"],
    );
    assert.deepEqual(provide?.rules?.["local/provide-only-in-root"], [
      "error",
      { allow: ROOT_FILES },
    ]);
  });

  test("refuses a raised cap, a relaxed override and a local rule turned off", () => {
    const config = readConfig();
    const raised: Config = {
      ...config,
      rules: {
        ...config.rules,
        "complexity/complexity": ["error", { cognitive: 16, cyclomatic: 999 }],
      },
    };
    assert.deepEqual(policyViolations(raised), [
      `complexity/complexity is not ${JSON.stringify(CAPS["complexity/complexity"])}`,
    ]);
    const relaxed: Config = {
      ...config,
      overrides: [
        ...config.overrides,
        { files: ["src/engine/**"], rules: { "eslint/max-lines": "off" } },
      ],
    };
    assert.deepEqual(policyViolations(relaxed), ["src/engine/** changes eslint/max-lines"]);
    const off: Config = {
      ...config,
      overrides: [
        ...config.overrides,
        { files: ["src/x.ts"], rules: { "local/pure-module": "off" } },
      ],
    };
    assert.deepEqual(policyViolations(off), ["src/x.ts turns local/pure-module off"]);
  });

  test("has a disable directive only where the allowlist says why", () => {
    const found = SOURCE_DIRS.flatMap((dir) => sources(join(ROOT, dir))).flatMap((path) =>
      directiveViolations(relative(ROOT, path), readFileSync(path, "utf8")),
    );
    assert.deepEqual(found, []);
  });

  test("refuses a directive that disables a cap, gives no reason or names no rule", () => {
    assert.deepEqual(
      directiveViolations("src/engine/x.ts", "// oxlint-disable max-lines\nconst a = 1;\n"),
      ["src/engine/x.ts: disables max-lines (no reason)"],
    );
    assert.deepEqual(
      directiveViolations(
        "src/a.ts",
        "const a = 1; /* eslint-disable-line complexity/complexity -- long */",
      ),
      ["src/a.ts: disables complexity/complexity (long)"],
    );
    assert.deepEqual(directiveViolations("src/a.ts", "// oxlint-disable\nexport {};"), [
      "src/a.ts: disables every rule",
    ]);
    assert.deepEqual(
      directiveViolations(
        "src/a.ts",
        "// oxlint-disable-next-line max-classes-per-file -- one small class per failure\nexport {};",
      ),
      ["src/a.ts: disables max-classes-per-file (one small class per failure)"],
    );
    assert.deepEqual(
      directiveViolations("src/a.ts", 'const s = "// oxlint-disable max-lines";'),
      [],
    );
  });

  test("reads the directives a file has", () => {
    const errors = readFileSync(join(ROOT, "src/errors.ts"), "utf8");
    assert.deepEqual(directivesOf(errors, ts.ScriptKind.TS), [
      { rules: ["max-classes-per-file"], reason: "one small class per failure, kept together." },
    ]);
  });

  test("pnpm lint reports a disable directive that suppresses nothing", () => {
    const Scripts = Schema.Struct({ scripts: Schema.Struct({ lint: Schema.String }) });
    const { scripts } = Schema.decodeUnknownSync(Schema.fromJsonString(Scripts))(
      readFileSync(join(ROOT, "package.json"), "utf8"),
    );
    assert.match(scripts.lint, /--report-unused-disable-directives(?:\s|$)/u);
    assert.match(scripts.lint, /--deny-warnings/u);
  });
});
