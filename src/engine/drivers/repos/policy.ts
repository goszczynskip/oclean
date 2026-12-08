import { basename, join, relative } from "node:path";
import { protectsAny, selectsAnyForDeletion } from "../../../domain/pathPattern.ts";
import { isAtOrUnder } from "../../../domain/paths.ts";
import { AbsolutePath, type EpochSeconds } from "../../../domain/primitives.ts";
import type { ArchiveRecord, HoldRecord } from "../../../domain/records.ts";
import { repoHolds } from "../../../domain/records.ts";
import type { RepoFacts } from "../../../domain/step.ts";
import { skippedArtifactNames } from "../../rules/repos.ts";
import type { KeptBy } from "../../withheld.ts";
import type { ReposConfig } from "./section.ts";

// Directories the search for repositories does not enter.
export const SKIP_DIRS: ReadonlySet<string> = new Set([
  ...skippedArtifactNames,
  ".git",
  "Library",
  ".Trash",
  "Archive",
]);

// Kept by a hold on its path or by config.json (repos.keep); null when not.
export const keptBy = (
  path: AbsolutePath,
  config: ReposConfig,
  holds: ReadonlyArray<HoldRecord>,
): KeptBy | null => {
  if (repoHolds(holds).some((hold) => hold.path === path)) return "Hold";
  return protectsAny(path, config.keep) ? "Config" : null;
};

export const isKept = (path: AbsolutePath, config: ReposConfig, holds: ReadonlyArray<HoldRecord>) =>
  keptBy(path, config, holds) !== null;

// Named by repos.delete (its paths or its names), and not kept by repos.keep:
// when the owner's words both keep and delete it, it is kept.
export const matchesDeleteRule = (repo: AbsolutePath, config: ReposConfig): boolean =>
  !protectsAny(repo, config.keep) &&
  (selectsAnyForDeletion(repo, config.deletePaths) ||
    selectsAnyForDeletion(basename(repo), config.deleteNames));

interface Neighbourhood {
  readonly linked: boolean;
  readonly linkedWorktrees: number;
}

// Why a repository may not be archived (nor trashed), or null if it may; the repositories inside
// its folder are nested.ts's.
export const archiveBlocker = (
  repo: AbsolutePath,
  around: Neighbourhood,
  config: ReposConfig,
): string | null => {
  if (!config.archiveRoots.some((root) => root !== repo && isAtOrUnder(repo, root))) {
    return "outside the archive roots";
  }
  if (around.linked) return "a linked worktree";
  return around.linkedWorktrees > 0 ? "has linked worktrees" : null;
};

// An archive no longer matches a repository used after it was made.
export const archiveIsStale = (archive: ArchiveRecord, facts: RepoFacts): boolean =>
  facts.lastActivity > archive.createdAt;

export const gcIsDue = (
  lastGc: EpochSeconds | undefined,
  now: EpochSeconds,
  config: ReposConfig,
): boolean => lastGc === undefined || lastGc < now - config.artifactAge;

const stamp = (now: EpochSeconds) => {
  const iso = new Date(now * 1000).toISOString();
  return `${iso.slice(0, 10).replaceAll("-", "")}-${iso.slice(11, 19).replaceAll(":", "")}`;
};

// ~/Workspace/a/b archived at a moment becomes Workspace__a__b__20261201-123000.tar.zst.
export const archiveFileFor = (
  repo: AbsolutePath,
  home: AbsolutePath,
  config: ReposConfig,
  now: EpochSeconds,
): AbsolutePath => {
  const name = relative(home, repo).split("/").join("__");
  return AbsolutePath.make(join(config.archiveDir, `${name}__${stamp(now)}.tar.zst`));
};
