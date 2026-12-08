// Git's word comes first and no rule can loosen it: anything tracked is never touched. A name that
// looks like secrets is never a build product, whatever a rule says. The one definition the claims,
// RemoveArtifacts and Archive's exclusions read, so what is removed is what an archive leaves out.
import { basename, dirname } from "node:path";
import { Effect } from "effect";
import { protectsAny, selectsForDeletion } from "../../../domain/pathPattern.ts";
import { isAtOrUnder } from "../../../domain/paths.ts";
import { AbsolutePath } from "../../../domain/primitives.ts";
import { Host } from "../../host.ts";
import {
  type ArtifactCondition,
  type ArtifactEvidence,
  type ArtifactRule,
  artifactRules,
  type DependencyFolder,
  dependencyFolders,
  projectIndicators,
  secretNamePatterns,
} from "../../rules/repos.ts";
import type { ReposEnvApi } from "./env.ts";
import type { ArtifactRuleFile, ReposConfig } from "./section.ts";

// .git says only that it is a repository, not what builds there.
const indicators = new Set(projectIndicators.filter((name) => name !== ".git"));

// Protecting: a hidden name (`.server.key`) looks like secrets as any other.
export const looksSecret = (name: string) => protectsAny(name.toLowerCase(), secretNamePatterns);

const conditionOf = (rule: ArtifactRuleFile): ArtifactCondition => {
  const { when } = rule;
  if ("sibling" in when) {
    return {
      _tag: "AnyOf",
      alternatives: when.sibling.map((glob) => ({ beside: [glob], inside: [] })),
    };
  }
  if ("inside" in when) {
    return {
      _tag: "AnyOf",
      alternatives: when.inside.map((name) => ({ beside: [], inside: [name] })),
    };
  }
  return { _tag: "ProjectIndicator" };
};

const fromConfig = (rule: ArtifactRuleFile): ArtifactRule => ({
  name: rule.name,
  condition: conditionOf(rule),
  source: "config.json",
  ...(rule.label === undefined ? {} : { label: rule.label }),
});

// The rules in force: built-ins not turned off, then the owner's, which win.
export const rulesOf = (config: ReposConfig): ReadonlyArray<ArtifactRule> => {
  const own = config.artifactRules.map((rule) => fromConfig(rule));
  const replaced = new Set([...config.artifactRulesDisabled, ...own.map((rule) => rule.name)]);
  return [...artifactRules.filter((rule) => !replaced.has(rule.name)), ...own];
};

const holds = (
  evidence: ArtifactEvidence,
  beside: ReadonlyArray<string>,
  inside: ReadonlyArray<string>,
) =>
  evidence.beside.every((glob) => beside.some((name) => selectsForDeletion(name, glob))) &&
  evidence.inside.every((name) => inside.includes(name));

// The folders from the one holding `dir` up to `root`, nearest first.
const above = (dir: AbsolutePath, root: AbsolutePath) => {
  const found: Array<AbsolutePath> = [];
  for (let at = dirname(dir); isAtOrUnder(AbsolutePath.make(at), root); at = dirname(at)) {
    found.push(AbsolutePath.make(at));
    if (at === root) break;
  }
  return found;
};

const indicatorAbove = (dir: AbsolutePath, root: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    for (const folder of above(dir, root)) {
      const names = yield* host.list(folder);
      if (names.some((name) => indicators.has(name))) return true;
    }
    return false;
  });

const evidenceHolds = (dir: AbsolutePath, alternatives: ReadonlyArray<ArtifactEvidence>) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const beside = yield* host.list(AbsolutePath.make(dirname(dir)));
    const inside = yield* host.list(dir);
    return alternatives.some((evidence) => holds(evidence, beside, inside));
  });

// Whether `dir`, which git ignores inside the repository or worktree
// `root`, is a build product by the rules in force.
export const isArtifact = (
  dir: AbsolutePath,
  root: AbsolutePath,
  rules: ReadonlyArray<ArtifactRule>,
) => {
  const name = basename(dir);
  const rule = rules.find((one) => one.name === name);
  if (rule === undefined || looksSecret(name)) return Effect.succeed(false);
  return rule.condition._tag === "AnyOf"
    ? evidenceHolds(dir, rule.condition.alternatives)
    : indicatorAbove(dir, root);
};

// Git lists only ignored directories holding no tracked file; the rules pick.
export const artifactsOf = (env: ReposEnvApi, root: AbsolutePath) =>
  Effect.gen(function* () {
    const rules = rulesOf(yield* env.config);
    const names = new Set(rules.map((rule) => rule.name));
    const dirs = yield* env.git.artifactDirs(root, names);
    return yield* Effect.filter(dirs, (dir) => isArtifact(dir, root, rules));
  });

const lockedBy = (folder: DependencyFolder, names: ReadonlyArray<string>) =>
  folder.tools.find((one) => one.lockfiles.some((lockfile) => names.includes(lockfile)))?.tool;

// The tool that installed a rebuildable folder of `root`'s (rules/repos.ts
// dependencyFolders): the nearest lockfile above it names it. Null for build
// output (dist, target, .next): no tool installs it.
export const toolOf = (dir: AbsolutePath, root: AbsolutePath) =>
  Effect.gen(function* () {
    const folder = dependencyFolders.get(basename(dir));
    if (folder === undefined) return null;
    const host = yield* Host;
    for (const holder of above(dir, root)) {
      const found = lockedBy(folder, yield* host.list(holder));
      if (found !== undefined) return found;
    }
    return folder.fallback;
  });
