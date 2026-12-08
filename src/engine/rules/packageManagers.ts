// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12. Paths, guards and regeneration semantics come
// from Mole's lib/clean/dev.sh; the format and the selection are ours.
// Left to other drivers: rustup, pyenv, rbenv, mise's installs and conda
// (runtimes), Docker's BuildX cache (docker), Xcode's and simulators' (xcode).
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { GuardTemplate, PathRule } from "../rule.ts";

const DRIVER = DriverId.make("packageManagers");
const trashContents = { _tag: "TrashContents" } as const;
const idle = (...names: [string, ...Array<string>]): GuardTemplate => ({
  _tag: "ToolNotRunning",
  names,
});

interface Spec {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly pattern: string;
  readonly line: number;
  readonly guards?: ReadonlyArray<GuardTemplate>;
  readonly action?: PathRule["action"];
  readonly regenerates?: PathRule["regenerates"];
}

// A cache its tool downloads or rebuilds again: Low risk, Trash its contents
// unless the spec names the tool's command.
const cache = (spec: Spec): PathRule => ({
  id: RuleId.make(spec.id),
  owner: { _tag: "Tool", driver: DRIVER, key: OwnerKey.make(spec.key), label: spec.label },
  pattern: spec.pattern,
  kind: "Cache",
  regenerates: spec.regenerates ?? "Redownloaded",
  risk: "Low",
  guards: spec.guards ?? [],
  action: spec.action ?? trashContents,
  source: `mole:lib/clean/dev.sh:${spec.line}`,
});

// A store that may hold what nothing downloads again (artifacts installed by
// hand): measured and pointed at, never removed by us.
const report = (spec: Spec & { readonly hint: string }): PathRule => ({
  ...cache(spec),
  regenerates: "Unknown",
  action: { _tag: "ReportOnly", hint: spec.hint },
});

// ~/.cache/<name>: the XDG cache folders Mole names one by one.
const dotCache = (name: string, label: string, line: number): PathRule =>
  cache({ id: `dot-cache-${name}`, key: name, label, pattern: `~/.cache/${name}`, line });

// [id, owner key, label, pattern, Mole's dev.sh line, comes back as]: caches
// whose contents go to the Trash with no guard but the engine's own.
type Row = readonly [string, string, string, string, number, PathRule["regenerates"]?];

const plain = (rows: ReadonlyArray<Row>): ReadonlyArray<PathRule> =>
  rows.map(([id, key, label, pattern, line, regenerates]) =>
    cache({ id, key, label, pattern, line, ...(regenerates === undefined ? {} : { regenerates }) }),
  );

const simple: ReadonlyArray<PathRule> = plain([
  ["npm-logs", "npm", "npm logs", "~/.npm/_logs", 691],
  ["npm-prebuilds", "npm", "npm prebuilds", "~/.npm/_prebuilds", 691],
  ["node-gyp", "node-gyp", "node-gyp headers", "~/.node-gyp", 1725],
  ["turbo-cache", "turbo", "Turbo cache", "~/.turbo/cache", 1726],
  ["vite-cache", "vite", "Vite cache", "~/.vite/cache", 1727],
  ["parcel-cache", "parcel", "Parcel cache", "~/.parcel-cache", 1730],
  ["pytest-cache", "pytest", "pytest cache", "~/.pytest_cache", 975, "Rebuilt"],
  ["gem-specs", "gem", "RubyGems spec cache", "~/.gem/specs", 1453],
  ["gem-cache", "gem", "RubyGems package cache", "~/.gem/ruby/*/cache", 1454],
  ["bundler-cache", "bundler", "Bundler cache", "~/.bundle/cache", 1455],
  ["cpan-build", "cpan", "CPAN build folders", "~/.cpan/build", 1461, "Rebuilt"],
  ["composer-legacy-cache", "composer", "Composer cache", "~/.composer/cache", 4463],
  ["composer-cache", "composer", "Composer cache", "~/Library/Caches/composer", 4464],
  ["hex-cache", "hex", "Hex cache", "~/.hex/cache", 6389],
  ["opam-download-cache", "opam", "opam downloads", "~/.opam/download-cache", 6397],
  ["swiftpm-library-cache", "swiftpm", "SwiftPM cache", "~/Library/Caches/org.swift.swiftpm", 3280],
  [
    "android-build-cache",
    "android",
    "Android build cache",
    "~/.android/build-cache",
    3272,
    "Rebuilt",
  ],
  ["android-cache", "android", "Android SDK cache", "~/.android/cache", 3273],
]);

const node: ReadonlyArray<PathRule> = [
  cache({
    id: "npm-cache",
    key: "npm",
    label: "npm cache",
    pattern: "~/.npm/_cacache",
    line: 676,
    guards: [idle("npm")],
    action: { _tag: "ToolCommand", argv: ["npm", "cache", "clean", "--force"] },
  }),
  cache({
    id: "pnpm-store",
    key: "pnpm",
    label: "pnpm store",
    // Where pnpm keeps it by default; `pnpm store path` wins when pnpm answers.
    pattern: "~/Library/pnpm/store/v*",
    line: 602,
    guards: [idle("pnpm")],
    action: { _tag: "ToolCommand", argv: ["pnpm", "store", "prune"] },
  }),
  cache({
    id: "pnpm-metadata",
    key: "pnpm",
    label: "pnpm metadata cache",
    pattern: "~/Library/Caches/pnpm/metadata*",
    line: 714,
    guards: [idle("pnpm")],
  }),
  cache({
    id: "yarn-classic-cache",
    key: "yarn",
    label: "Yarn cache",
    pattern: "~/Library/Caches/Yarn",
    line: 724,
    guards: [idle("yarn")],
  }),
  cache({
    id: "bun-cache",
    key: "bun",
    label: "Bun cache",
    // `bun pm cache rm` refuses outside a project: the Trash, as Mole does
    // when it cannot run bun.
    pattern: "~/.bun/install/cache",
    line: 624,
    guards: [idle("bun", "bunx")],
  }),
  cache({
    id: "corepack-cache",
    key: "corepack",
    label: "Corepack cache",
    pattern: "~/.cache/node/corepack",
    line: 177,
    guards: [idle("corepack")],
    action: { _tag: "ToolCommand", argv: ["corepack", "cache", "clean"] },
  }),
];

const python: ReadonlyArray<PathRule> = [
  cache({
    id: "pip-cache",
    key: "pip",
    label: "pip cache",
    pattern: "~/Library/Caches/pip",
    line: 958,
    guards: [idle("pip", "pip3")],
    action: { _tag: "ToolCommand", argv: ["pip3", "cache", "purge"] },
  }),
  cache({
    id: "uv-cache",
    key: "uv",
    label: "uv cache",
    pattern: "~/.cache/uv",
    line: 216,
    guards: [idle("uv", "uvx")],
    action: { _tag: "ToolCommand", argv: ["uv", "cache", "prune"] },
  }),
  cache({
    id: "poetry-artifacts",
    key: "poetry",
    label: "Poetry artifacts",
    pattern: "~/Library/Caches/pypoetry/artifacts",
    line: 970,
    guards: [idle("poetry")],
  }),
  cache({
    id: "poetry-cache",
    key: "poetry",
    label: "Poetry cache",
    pattern: "~/Library/Caches/pypoetry/cache",
    line: 971,
    guards: [idle("poetry")],
  }),
];

const compiled: ReadonlyArray<PathRule> = [
  cache({
    id: "go-modcache",
    key: "go",
    label: "Go module cache",
    pattern: "~/go/pkg/mod",
    line: 1252,
    guards: [idle("go", "gopls")],
    // Its files are read-only: go removes them cleanly.
    action: { _tag: "ToolCommand", argv: ["go", "clean", "-modcache"] },
  }),
  cache({
    id: "go-build-cache",
    key: "goBuild",
    label: "Go build cache",
    pattern: "~/Library/Caches/go-build",
    line: 1256,
    regenerates: "Rebuilt",
    guards: [idle("go", "gopls")],
    action: { _tag: "ToolCommand", argv: ["go", "clean", "-cache"] },
  }),
  cache({
    id: "cargo-registry-cache",
    key: "cargo",
    label: "Cargo registry cache",
    pattern: "~/.cargo/registry/cache",
    line: 1325,
    guards: [idle("cargo", "rustc", "rustdoc", "clippy-driver", "cargo-nextest")],
  }),
  cache({
    id: "dart-analysis-cache",
    key: "dart",
    label: "Dart analysis cache",
    pattern: "~/.dartServer",
    line: 4452,
    regenerates: "Rebuilt",
    guards: [idle("dart", "flutter")],
  }),
];

const jvm: ReadonlyArray<PathRule> = [
  report({
    id: "gradle-caches",
    key: "gradle",
    label: "Gradle caches",
    pattern: "~/.gradle/caches",
    line: 3385,
    hint: "Gradle 8 removes what no build used for 30 days; run `gradle --stop` and `gradle cleanBuildCache` for more.",
  }),
  report({
    id: "gradle-daemon",
    key: "gradle",
    label: "Gradle daemons",
    pattern: "~/.gradle/daemon",
    line: 3403,
    hint: "A running Gradle daemon logs and works here; `gradle --stop` ends them.",
  }),
  report({
    id: "maven-repository",
    key: "maven",
    label: "Maven repository",
    pattern: "~/.m2/repository",
    line: 3293,
    hint: "Holds what `mvn install` put there by hand, which no build downloads again; remove old groups yourself.",
  }),
  report({
    id: "ivy-cache",
    key: "ivy",
    label: "Ivy cache",
    pattern: "~/.ivy2/cache",
    line: 3293,
    hint: "May hold artifacts published locally; review it yourself.",
  }),
];

const dotCaches: ReadonlyArray<PathRule> = [
  dotCache("poetry", "Poetry cache", 962),
  dotCache("ruff", "Ruff cache", 973),
  dotCache("mypy", "mypy cache", 974),
  dotCache("typescript", "TypeScript cache", 1722),
  dotCache("electron", "Electron downloads", 1723),
  dotCache("node-gyp", "node-gyp cache", 1724),
  dotCache("vite", "Vite cache", 1728),
  dotCache("webpack", "webpack cache", 1729),
  dotCache("eslint", "ESLint cache", 1731),
  dotCache("prettier", "Prettier cache", 1732),
  dotCache("swift-package-manager", "SwiftPM cache", 3279),
  dotCache("bazel", "Bazel cache", 4472),
  dotCache("zig", "Zig cache", 4473),
  dotCache("terraform", "Terraform cache", 4481),
  dotCache("gitlab-runner", "GitLab Runner cache", 4486),
  dotCache("prisma", "Prisma engines", 6329),
  dotCache("pre-commit", "pre-commit environments", 6377),
  dotCache("curl", "curl cache", 6381),
  dotCache("wget", "wget cache", 6382),
];

export const packageManagersRules: ReadonlyArray<PathRule> = [
  ...node,
  ...simple,
  ...python,
  ...compiled,
  ...jvm,
  ...dotCaches,
];
