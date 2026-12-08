// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12: PURGE_TARGETS, PURGE_PROJECT_INDICATORS,
// PURGE_MONOREPO_INDICATORS and the default search roots
// (lib/clean/purge_shared.sh:18-105), MIN_AGE_DAYS and the artifact guards of
// is_protected_purge_artifact (lib/clean/project.sh:17, 942-1043). The names
// marked "ours" and the project-indicator fallback for names Mole asks
// nothing of are this program's.
import type { PathRule } from "../rule.ts";

// One alternative of a rule's evidence: every glob in `beside` has a match
// next to the folder, and every name in `inside` is in it. Empty lists hold
// trivially.
export interface ArtifactEvidence {
  readonly beside: ReadonlyArray<string>;
  readonly inside: ReadonlyArray<string>;
}

export type ArtifactCondition =
  // Any one alternative suffices.
  | { readonly _tag: "AnyOf"; readonly alternatives: ReadonlyArray<ArtifactEvidence> }
  // A project indicator (other than .git, which every repository has) in the
  // folder holding it, or in one above it up to the repository's root.
  | { readonly _tag: "ProjectIndicator" };

export interface ArtifactRule {
  readonly name: string;
  readonly condition: ArtifactCondition;
  // Where the knowledge came from: "mole:<file>:<line>", "ours" or "config.json".
  readonly source: string;
  // What the UI calls it ("Zig build cache"); the name when absent.
  readonly label?: string;
}

const beside = (...names: ReadonlyArray<string>): ArtifactEvidence => ({
  beside: names,
  inside: [],
});
const inside = (...names: ReadonlyArray<string>): ArtifactEvidence => ({
  beside: [],
  inside: names,
});

const PURGE = "mole:lib/clean/purge_shared.sh:18";
const GUARDS = "mole:lib/clean/project.sh:942";

const indicated = (name: string, source = PURGE): ArtifactRule => ({
  name,
  condition: { _tag: "ProjectIndicator" },
  source,
});

const guarded = (name: string, ...alternatives: ReadonlyArray<ArtifactEvidence>): ArtifactRule => ({
  name,
  condition: { _tag: "AnyOf", alternatives },
  source: GUARDS,
});

const dotnet = ["*.csproj", "*.fsproj", "*.vbproj"].flatMap((project) =>
  ["Debug", "Release"].map((config) => ({ beside: [project], inside: [config] })),
);

// Mole's 34 purge targets, with the evidence its guards ask for.
const portedArtifactRules: ReadonlyArray<ArtifactRule> = [
  guarded("node_modules", beside("package.json")),
  guarded("target", beside("Cargo.toml"), beside("pom.xml"), inside(".rustc_info.json")),
  indicated("build"),
  indicated("dist"),
  guarded("venv", inside("pyvenv.cfg")),
  guarded(".venv", inside("pyvenv.cfg")),
  indicated(".pytest_cache"),
  indicated(".mypy_cache"),
  indicated(".tox"),
  indicated(".nox"),
  indicated(".ruff_cache"),
  indicated(".gradle"),
  indicated(".terragrunt-cache"),
  indicated("__pycache__"),
  indicated(".next"),
  indicated(".nuxt"),
  indicated(".output"),
  // Only PHP Composer's: Go's, Rails' and unknown vendor folders are sources.
  guarded("vendor", beside("composer.json")),
  // Only .NET's, with a configuration folder inside.
  guarded("bin", ...dotnet),
  indicated("obj"),
  indicated(".turbo"),
  indicated(".parcel-cache"),
  indicated(".dart_tool"),
  indicated(".zig-cache"),
  indicated("zig-out"),
  indicated(".angular"),
  indicated(".svelte-kit"),
  indicated(".astro"),
  indicated("coverage"),
  guarded("DerivedData", inside("info.plist"), inside("Build")),
  indicated("Pods"),
  indicated(".cxx"),
  indicated(".expo"),
  guarded(".build", beside("Package.swift"), inside("workspace-state.json"), inside("build.db")),
];

// The names this program removed before the port and Mole does not list.
const ourArtifactRules: ReadonlyArray<ArtifactRule> = [
  ".vercel",
  ".wrangler",
  ".vite",
  "out",
  ".nyc_output",
].map((name) => indicated(name, "ours"));

export const artifactRules: ReadonlyArray<ArtifactRule> = [
  ...portedArtifactRules,
  ...ourArtifactRules,
];

// Which rebuildable folders are installed dependencies rather than build
// output, and which tool made them: the lockfile nearest above the folder
// (up to the repository's root) names it, in this order; without one, the
// fallback. Ours. A monorepo's packages share the root's lockfile.
interface DependencyTool {
  readonly tool: string;
  readonly lockfiles: ReadonlyArray<string>;
}

export interface DependencyFolder {
  readonly tools: ReadonlyArray<DependencyTool>;
  readonly fallback: string;
}

const python: DependencyFolder = {
  tools: [
    { tool: "uv", lockfiles: ["uv.lock"] },
    { tool: "poetry", lockfiles: ["poetry.lock"] },
    { tool: "pipenv", lockfiles: ["Pipfile.lock"] },
    { tool: "pdm", lockfiles: ["pdm.lock"] },
  ],
  fallback: "pip",
};

export const dependencyFolders: ReadonlyMap<string, DependencyFolder> = new Map([
  [
    "node_modules",
    {
      tools: [
        { tool: "pnpm", lockfiles: ["pnpm-lock.yaml"] },
        { tool: "yarn", lockfiles: ["yarn.lock"] },
        { tool: "bun", lockfiles: ["bun.lock", "bun.lockb"] },
        { tool: "npm", lockfiles: ["package-lock.json", "npm-shrinkwrap.json"] },
      ],
      fallback: "npm",
    },
  ],
  [".venv", python],
  ["venv", python],
  ["vendor", { tools: [{ tool: "composer", lockfiles: ["composer.lock"] }], fallback: "composer" }],
  ["Pods", { tools: [{ tool: "cocoapods", lockfiles: ["Podfile.lock"] }], fallback: "cocoapods" }],
]);

// Ignored folders whose names say they may hold secrets or credentials:
// never a build product, never offered for removal, whatever a rule says.
// Globs over the lowercased name. Ours.
export const secretNamePatterns: ReadonlyArray<string> = [
  ".env*",
  "*.pem",
  "*.p12",
  "*.pfx",
  "*.key",
  "*key*",
  "*secret*",
  "*credential*",
  "*password*",
  "*token*",
  ".ssh",
  ".gnupg",
  ".gpg",
  ".aws",
  ".azure",
  ".gcloud",
  ".kube",
  ".docker",
  ".netrc",
  ".npmrc",
  ".pypirc",
  "*keychain*",
  "*vault*",
];

// Ignored directories this big and up, at most this many per repository,
// are offered as unknown (Deeper mode).
export const IGNORED_MIN_BYTES = 50_000_000;
export const IGNORED_TOP = 5;

// The folder names the search for repositories never enters: the build
// products this program knew before the port (the search's behaviour is
// unchanged by the port).
export const skippedArtifactNames: ReadonlySet<string> = new Set([
  "node_modules",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".vercel",
  ".output",
  ".astro",
  ".expo",
  ".wrangler",
  ".parcel-cache",
  ".vite",
  ".angular",
  "dist",
  "build",
  "out",
  "target",
  ".build",
  "DerivedData",
  "Pods",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".gradle",
  "coverage",
  ".nyc_output",
]);

// Files that make a folder a project (PURGE_PROJECT_INDICATORS) and a
// monorepo (PURGE_MONOREPO_INDICATORS).
export const projectIndicators: ReadonlyArray<string> = [
  "package.json",
  "Cargo.toml",
  "go.mod",
  "pyproject.toml",
  "requirements.txt",
  "pom.xml",
  "build.gradle",
  "terragrunt.hcl",
  "Gemfile",
  "composer.json",
  "pubspec.yaml",
  "Package.swift",
  "Makefile",
  "build.zig",
  "build.zig.zon",
  ".git",
];

// Build products with anything changed this recently are in use: left alone
// (MIN_AGE_DAYS), and checked again right before they go.
export const ARTIFACT_RECENT_DAYS = 7;

// Where coding agents keep linked worktrees of the owner's repositories,
// outside the scan roots: `<home>/<project>/<worktree>` (Mole's default
// search roots, plus OpenCode's own).
export const agentWorktreeHomes: ReadonlyArray<string> = [
  "~/.local/share/opencode/worktree",
  "~/.codex/worktrees",
  "~/.claude/worktrees",
  "~/.t3/worktrees",
];

// The repos driver claims by git, not by path rule: no PathRule of its own.
export const reposRules: ReadonlyArray<PathRule> = [];
