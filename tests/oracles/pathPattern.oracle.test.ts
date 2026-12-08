// Path patterns (laws G1–G5, owner decision 2026-12-04): on generated paths
// with and without hidden folders and generated patterns, a rule that keeps
// (repos.keep, an app's data a tool manages) reads `*` and `**` over hidden
// names as over any other, a rule that deletes (repos.delete's paths and
// names, the Mole-ported rules) reads them as a shell does and takes a hidden
// name only where the pattern spells its dot, whatever a pattern deletes it
// also keeps, and a repository both kept and named for deletion is kept.
// Under /private, the allowlist permits deletion, so it is a deleting rule:
// a hidden folder there is refused unless an entry spells its dot.
import { type Arbitrary, array, constantFrom, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import type { ReposConfig } from "../../src/engine/drivers/repos/section.ts";
import { AbsolutePath } from "../../src/domain/primitives.ts";
import type { PathRule } from "../../src/engine/rule.ts";
import type { ManagedData } from "../../src/engine/driver.ts";
import type { OwnerRef } from "../../src/engine/claim.ts";
import type { HoldRecord } from "../../src/domain/records.ts";

const HOME = "/h";

// Names a path holds: plain, hidden, one that looks like another's start,
// and dots inside a name (not hiding it).
const NAMES = ["a", "b", ".a", ".b", "ab", "a.b", ".a.b", "a,.b"] as const;

// Pattern segments: literal and hidden names, wildcards, a dot spelled in a
// brace or a class, and `**`.
const SEGMENTS = [
  "a",
  "b",
  ".a",
  ".b",
  "*",
  "?",
  "a*",
  "*b",
  "?b",
  ".*",
  "**",
  "{.a,b}",
  "[.]a",
  "*.b",
  "a,.b",
  "\\.a",
] as const;

// A hold on the repository, on another one, or on an app.
const HELD = ["none", "repo", "elsewhere", "app"] as const;

interface Plan {
  readonly path: ReadonlyArray<string>;
  readonly pattern: ReadonlyArray<string>;
  readonly kept: ReadonlyArray<string>;
  readonly held: (typeof HELD)[number];
}

const historyArb: Arbitrary<Plan> = record({
  path: array(constantFrom(...NAMES), { minLength: 1, maxLength: 4 }),
  pattern: array(constantFrom(...SEGMENTS), { minLength: 1, maxLength: 4 }),
  kept: array(constantFrom(...SEGMENTS), { minLength: 1, maxLength: 4 }),
  held: constantFrom(...HELD),
});

const absolute = (segments: ReadonlyArray<string>) => `${HOME}/${segments.join("/")}`;

// A bare name pattern that starts with an escape is Node's to read: it takes
// no hidden name (`\\.a` against `.a`), where a path pattern's does.
const escaped = (namePattern: string) => namePattern.startsWith("\\");

// ---- the model: written from the owner's words, not from matchesGlob ----------------------

// The alternatives a segment spells: a brace's each, a class of one character
// or an escaped one as that character.
const alternatives = (segment: string): ReadonlyArray<string> => {
  if (segment.startsWith("{") && segment.endsWith("}")) return segment.slice(1, -1).split(",");
  return [segment.replace("[.]", ".").replace("\\.", ".")];
};

// One name against one alternative: `*` any run of characters, `?` any one.
const fits = (name: string, glob: string): boolean => {
  if (glob === "") return name === "";
  const [first, ...rest] = glob;
  const tail = rest.join("");
  if (first === "*") {
    return [...Array.from({ length: name.length + 1 }).keys()].some((cut) =>
      fits(name.slice(cut), tail),
    );
  }
  if (name === "") return false;
  return (first === "?" || first === name[0]) && fits(name.slice(1), tail);
};

const hidden = (name: string) => name.startsWith(".");

// A segment takes a name; deleting, a hidden one only where the segment
// spells its dot.
const takes = (name: string, segment: string, deleting: boolean) =>
  alternatives(segment).some(
    (glob) => fits(name, glob) && (!deleting || !hidden(name) || glob.startsWith(".")),
  );

// `**` takes any run of names (deleting, no hidden one); at the end of a
// pattern, at least one.
const modelMatch = (
  names: ReadonlyArray<string>,
  segments: ReadonlyArray<string>,
  deleting: boolean,
): boolean => {
  const [segment, ...rest] = segments;
  if (segment === undefined) return names.length === 0;
  if (segment !== "**") {
    const [name, ...after] = names;
    return (
      name !== undefined && takes(name, segment, deleting) && modelMatch(after, rest, deleting)
    );
  }
  const least = rest.length === 0 ? 1 : 0;
  for (let count = least; count <= names.length; count += 1) {
    const taken = names.slice(0, count);
    if (deleting && taken.some((name) => hidden(name))) return false;
    if (modelMatch(names.slice(count), rest, deleting)) return true;
  }
  return false;
};

const keeps = (path: ReadonlyArray<string>, pattern: ReadonlyArray<string>) =>
  modelMatch(path, pattern, false);

const deletes = (path: ReadonlyArray<string>, pattern: ReadonlyArray<string>) =>
  modelMatch(path, pattern, true);

// How much of a pattern is written out before its first wildcard.
const WILD = new Set(["*", "?", "[", "{"]);
const literalPrefix = (pattern: string) => {
  const at = pattern.split("").findIndex((char) => WILD.has(char));
  return at === -1 ? pattern.length : at;
};

// Of two path rules, the one that names the path and spells most of it out;
// the first on a tie; none when neither names it.
const mostSpecific = (plan: Plan) => {
  const named = [
    { id: "kept", segments: plan.kept },
    { id: "pattern", segments: plan.pattern },
  ].filter((rule) => deletes(plan.path, rule.segments));
  const best = named.toSorted(
    (a, b) => literalPrefix(absolute(b.segments)) - literalPrefix(absolute(a.segments)),
  );
  return best[0]?.id ?? null;
};

// ---- production --------------------------------------------------------------------------

const configOf = (fields: Partial<ReposConfig>): ReposConfig =>
  ({ keep: [], deletePaths: [], deleteNames: [], ...fields }) as unknown as ReposConfig;

const ruleOf = (pattern: string, id = "r"): PathRule =>
  ({
    id,
    owner: { _tag: "Tool", driver: "devToolData", key: "k", label: "k" },
    pattern,
    kind: "Cache",
    regenerates: "Rebuilt",
    risk: "Low",
    guards: [],
    action: { _tag: "TrashContents" },
    source: "mole:x:1",
  }) as unknown as PathRule;

const OWNER = { driver: "appFootprint", key: "com.example.app", label: "App" } as OwnerRef;

const managedOf = (pattern: string): ReadonlyArray<ManagedData> => [
  {
    driver: "docker",
    by: "Tool",
    ids: ["com.example.app"],
    paths: [pattern],
  } as unknown as ManagedData,
];

const holdsOf = (plan: Plan, path: string) => {
  const repo = { _tag: "Repo", path, until: null, createdAt: 0 };
  const held = {
    none: [],
    repo: [repo],
    elsewhere: [{ ...repo, path: `${path}x` }],
    app: [{ _tag: "App", bundleId: "com.example.app", path, until: null, createdAt: 0 }],
  };
  return held[plan.held] as unknown as ReadonlyArray<HoldRecord>;
};

const drive = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const { protects, selectsForDeletion } = await import("../../src/domain/pathPattern.ts");
  const { protectionReason } = await import("../../src/engine/protection.ts");
  const { isKept, matchesDeleteRule } = await import("../../src/engine/drivers/repos/policy.ts");
  const { ruleFor } = await import("../../src/engine/rule.ts");
  const { managerOf } = await import("../../src/engine/drivers/appFootprint/managed.ts");
  const path = absolute(plan.path);
  const pattern = absolute(plan.pattern);
  const kept = absolute(plan.kept);
  const namePattern = plan.pattern.at(-1) ?? "";
  const repo = AbsolutePath.make(path);
  const home = AbsolutePath.make(HOME);
  observe("modes", {
    protects: protects(path, pattern),
    selectsForDeletion: selectsForDeletion(path, pattern),
  });
  observe("rules", {
    keepRepos: isKept(repo, configOf({ keep: [pattern] }), holdsOf(plan, path)),
    managed: managerOf(managedOf(pattern), home, repo, OWNER) !== undefined,
    deletePaths: matchesDeleteRule(repo, configOf({ deletePaths: [pattern] })),
    deleteNames: escaped(namePattern)
      ? null
      : matchesDeleteRule(repo, configOf({ deleteNames: [namePattern] })),
    pathRule: ruleFor(repo, [ruleOf(kept, "kept"), ruleOf(pattern, "pattern")], home)?.id ?? null,
    keptAndDeleted: matchesDeleteRule(repo, configOf({ deletePaths: [pattern], keep: [kept] })),
  });
  // What protects a path under the root (the allowlist's /private/var/folders/**,
  // or /private/var/db, on none of it): nothing, or why, naming /private.
  const under = (root: string) => {
    const reason = protectionReason(AbsolutePath.make(`${root}/${plan.path.join("/")}`), {
      home,
      running: [],
    });
    return reason === null ? "allowed" : typeof reason === "string" && reason.includes("/private");
  };
  observe("private", { allowed: under("/private/var/folders"), other: under("/private/var/db") });
};

// ---- the laws -----------------------------------------------------------------------------

type Observations = ReadonlyArray<{ checkpoint: string; value: unknown }>;

const seen = (observations: Observations, checkpoint: string): unknown =>
  observations.find((one) => one.checkpoint === checkpoint)?.value;

const check = (plan: Plan, observations: Observations): Verdict => {
  const modes = seen(observations, "modes") as { protects: boolean; selectsForDeletion: boolean };
  const rules = seen(observations, "rules") as Record<string, unknown>;
  const allowed = seen(observations, "private");
  // `/private/var/folders/**` spells no dot: it takes what `**` deletes.
  const allowlisted = deletes(plan.path, ["**"]);
  const name = [plan.path.at(-1) ?? ""];
  const namePattern = [plan.pattern.at(-1) ?? ""];
  const under = [...plan.pattern, "**"];
  return (
    differs(
      "modes",
      "G1 a pattern that protects takes hidden names as any other",
      modes.protects,
      keeps(plan.path, plan.pattern),
    ) ??
    differs(
      "modes",
      "G2 a pattern that deletes takes a hidden name only where it spells the dot, as a shell does",
      modes.selectsForDeletion,
      deletes(plan.path, plan.pattern),
    ) ??
    differs(
      "modes",
      "G3 whatever a pattern selects for deletion it also protects",
      modes.selectsForDeletion && !modes.protects,
      false,
    ) ??
    differs(
      "rules",
      "G1 repos.keep and an app's data a tool manages protect; G2 repos.delete's paths and names and the Mole-ported rules delete",
      {
        keepRepos: rules["keepRepos"],
        managed: rules["managed"],
        deletePaths: rules["deletePaths"],
        deleteNames: rules["deleteNames"],
        pathRule: rules["pathRule"],
      },
      {
        keepRepos: plan.held === "repo" || keeps(plan.path, plan.pattern),
        managed: keeps(plan.path, plan.pattern) || keeps(plan.path, under),
        deletePaths: deletes(plan.path, plan.pattern),
        deleteNames: escaped(namePattern[0] ?? "") ? null : deletes(name, namePattern),
        pathRule: mostSpecific(plan),
      },
    ) ??
    differs(
      "rules",
      "G4 when unsure, keep: a repository both kept and named for deletion is not deleted",
      rules["keptAndDeleted"],
      deletes(plan.path, plan.pattern) && !keeps(plan.path, plan.kept),
    ) ??
    differs(
      "private",
      allowlisted
        ? "G2 the /private allowlist permits deletion as a deleting rule: under an allowed subtree a path with no hidden folder may go; elsewhere the refusal says /private"
        : "G5 a hidden path under /private is refused unless an allowlist entry names its dotted segment, and the refusal says /private",
      allowed,
      { allowed: allowlisted ? "allowed" : true, other: true },
    ) ??
    pass
  );
};

const plan = (path: string, pattern: string, kept = "b"): Plan => ({
  path: path.split("/"),
  pattern: pattern.split("/"),
  kept: kept.split("/"),
  held: "none",
});

// The owner's examples: `**` and `*` over a hidden folder, a pattern naming
// a dotted segment, and the same path both kept and deleted.
const FIXED: ReadonlyArray<{ readonly name: string; readonly history: Plan }> = [
  { name: "** keeps a hidden folder, deletes none", history: plan("a/.b/a", "a/**") },
  { name: "* over a hidden name", history: plan("a/.a", "a/*") },
  { name: "a pattern naming .a/**", history: plan(".a/b", ".a/**") },
  { name: "**/.b under a hidden folder", history: plan(".a/.b", "**/.b") },
  { name: "**/.b under a plain one", history: plan("a/.b", "**/.b") },
  { name: "a brace spells the dot", history: plan("a/.a", "a/{.a,b}") },
  { name: "kept and deleted", history: plan("a/.b", "a/.b", "a/**") },
  { name: "a hidden name ending in .b", history: plan(".a.b", "*.b") },
  { name: "a dot inside a name, not hiding it", history: plan("a,.b", "a,.b") },
  { name: "held, no pattern keeps it", history: { ...plan("a", "b"), held: "repo" } },
  { name: "a hidden folder under an allowed /private subtree", history: plan("a/.b/a", "a") },
  { name: "the rule that spells more wins", history: plan("a/b", "a/*", "*/b") },
  { name: "*.b keeps a folder named .b", history: plan(".b/a", "*.b") },
  { name: "an escaped dot names a hidden folder", history: plan(".a/b", "\\.a/*") },
  { name: "a literal ,. inside a name over a hidden folder", history: plan("a,.b/.b", "a,.b") },
];

oracleProperty<Plan, null>({
  id: "pathPattern",
  law: {
    statement:
      "For every path (with or without hidden folders) and every glob, a protecting rule (repos.keep, a hold, an app's data a tool manages) takes hidden names as any other (G1), a deleting rule (repos.delete's paths and names, the Mole-ported path rules, the most specific of which applies, the /private allowlist) takes a hidden name only where a segment of the pattern spells its dot, as a shell does (G2), whatever a pattern selects for deletion it also protects (G3), a repository both kept and named for deletion is kept (G4), and a hidden path under /private is refused unless an allowlist entry names its dotted segment (G5)",
    authority:
      "owner decision 2026-12-04 (hidden folders in path patterns: protecting rules include them, deleting rules behave like a shell; one helper with two modes; when unsure, keep; the /private allowlist is a permission to delete, so a deleting rule)",
    limits:
      "Globs of literal names, `*`, `?`, `**`, a brace, a one-character class and an escaped dot, over eight names under one home: extglobs, ranges and a bare name pattern that starts with an escape are Node's; the /private allowlist over one allowed subtree (no entry spells a dot) and one refused; the name lists (secrets, bundle ids, siblings, profiles) are example tests (tests/engine-guards.test.ts, tests/config-sources.test.ts)",
  },
  owns: [
    "src/domain/pathPattern.ts#protects",
    "src/domain/pathPattern.ts#selectsForDeletion",
    "src/domain/pathPattern.ts#protectsAny",
    "src/domain/pathPattern.ts#selectsAnyForDeletion",
    "src/engine/drivers/repos/policy.ts#isKept",
    "src/engine/drivers/repos/policy.ts#matchesDeleteRule",
    "src/engine/rule.ts#ruleFor",
    "src/engine/drivers/appFootprint/managed.ts#managerOf",
    "src/engine/protection.ts#protectionReason",
  ],
  histories: { arbitrary: historyArb, runs: 1500, fixedSeeds: [1, 2], fixed: FIXED },
  model: () => null,
  driver: recording(drive),
  check: (history, observations) => thrownVerdict(observations) ?? check(history, observations),
});
