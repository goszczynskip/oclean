// config.json `repos`: where the repos driver looks, what it keeps, trashes and archives, and when.
// The archives driver reads it too (its archives are this driver's). Loaded without the driver
// (drivers/manifest.ts); no Node: the plugin's window decodes it.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import {
  about,
  Days,
  defineSection,
  FolderName,
  scanFields,
} from "../../../domain/configSection.ts";
import { PathText, tilde } from "../../../domain/paths.ts";
import { AbsolutePath, DAY_SECONDS } from "../../../domain/primitives.ts";

// When a git-ignored folder of that name is a build product: a file next to
// it (any one of the globs), a name inside it (any one), or a project
// indicator next to it or above it up to the repository's root.
export const ArtifactWhen = Schema.Union([
  Schema.Struct({ sibling: Schema.NonEmptyArray(Schema.NonEmptyString) }),
  Schema.Struct({ inside: Schema.NonEmptyArray(Schema.NonEmptyString) }),
  Schema.Struct({ indicator: Schema.Literal(true) }),
]);
export type ArtifactWhen = typeof ArtifactWhen.Type;

// The owner's own build-product rule; one named like a built-in replaces it.
export const ArtifactRuleFile = Schema.Struct({
  name: FolderName,
  when: ArtifactWhen,
  label: Schema.optionalKey(Schema.NonEmptyString),
});
export type ArtifactRuleFile = typeof ArtifactRuleFile.Type;

// `name (sibling: build.zig)`: one rule as configDiff lists it.
export const artifactRuleText = (rule: ArtifactRuleFile) => {
  const when =
    "sibling" in rule.when
      ? `sibling: ${rule.when.sibling.join(", ")}`
      : "inside" in rule.when
        ? `inside: ${rule.when.inside.join(", ")}`
        : "indicator";
  return `${rule.name} (${when})`;
};

export const DEFAULT_DELETE_REMOTE = true;

const ReposSection = Schema.Struct({
  roots: Schema.NonEmptyArray(PathText).annotate(about("where to look for repositories")),
  archive_roots: Schema.Array(PathText).annotate(
    about("only repositories under these are archived"),
  ),
  archive_dir: PathText.annotate(about("where archives go")),
  keep: Schema.Array(PathText).annotate(
    about("repositories never archived or trashed (globs); the Disk panel's Ignore adds here"),
  ),
  delete: Schema.Struct({
    paths: Schema.Array(PathText),
    names: Schema.Array(Schema.String),
  }).annotate(
    about(
      "repositories trashed without an archive when idle: `paths` (globs, `**` crosses folders) or folder `names`",
    ),
  ),
  archive_days: Days.annotate(
    about("an idle repository is archived, and its original proposed for the Trash, after this"),
  ),
  worktree_days: Days.annotate(about("an idle linked worktree is proposed for removal after this")),
  artifact_days: Days.annotate(about("an idle repository's build products are removed after this")),
  delete_remote_branches: Schema.optionalKey(
    Schema.Boolean.annotate(
      about(`delete a merged pull request's branch on the remote too (${DEFAULT_DELETE_REMOTE})`),
    ),
  ),
  artifact_rules: Schema.optionalKey(
    Schema.Array(ArtifactRuleFile).annotate(
      about("build-product rules besides the built-in ones (below)"),
    ),
  ),
  artifact_rules_disabled: Schema.optionalKey(
    Schema.Array(FolderName).annotate(about("built-in build-product rules turned off, by name")),
  ),
  ...scanFields,
});
export type ReposSection = typeof ReposSection.Type;

export interface ReposConfig {
  readonly roots: ReadonlyArray<AbsolutePath>;
  readonly archiveRoots: ReadonlyArray<AbsolutePath>;
  readonly archiveDir: AbsolutePath;
  // Glob patterns over absolute paths.
  readonly keep: ReadonlyArray<string>;
  readonly deletePaths: ReadonlyArray<string>;
  // Glob patterns over a repository's directory name.
  readonly deleteNames: ReadonlyArray<string>;
  // Ages in seconds.
  readonly archiveAge: number;
  readonly worktreeAge: number;
  readonly artifactAge: number;
  // Delete a merged pull request's branch on its remote, not only locally.
  readonly deleteRemoteBranches: boolean;
  readonly artifactRules: ReadonlyArray<ArtifactRuleFile>;
  readonly artifactRulesDisabled: ReadonlyArray<string>;
}

export const reposSection = defineSection({
  schema: ReposSection,
  optional: false,
  about: "repositories: where to look, what to keep, trash and archive, and when",
  keep: {
    driver: "repos",
    entryOf: (ownerKey, home) => (ownerKey.startsWith("/") ? tilde(ownerKey, home) : null),
    ownerKeyOf: (entry, at) => at(entry),
    globs: true,
    entries: (section) => section.keep,
  },
  folders: (section) => ({
    roots: section.roots,
    archive_roots: section.archive_roots,
    keep: section.keep,
    "delete.paths": section.delete.paths,
  }),
  resolve: (section, at): ReposConfig => ({
    roots: section.roots.map((root) => AbsolutePath.make(at(root))),
    archiveRoots: section.archive_roots.map((root) => AbsolutePath.make(at(root))),
    archiveDir: AbsolutePath.make(at(section.archive_dir)),
    keep: section.keep.map(at),
    deletePaths: section.delete.paths.map(at),
    deleteNames: section.delete.names,
    archiveAge: section.archive_days * DAY_SECONDS,
    worktreeAge: section.worktree_days * DAY_SECONDS,
    artifactAge: section.artifact_days * DAY_SECONDS,
    deleteRemoteBranches: section.delete_remote_branches ?? DEFAULT_DELETE_REMOTE,
    artifactRules: section.artifact_rules ?? [],
    artifactRulesDisabled: section.artifact_rules_disabled ?? [],
  }),
});
