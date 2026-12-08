// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { AbsolutePath, Bytes, EpochSeconds, NonNegativeInt } from "./primitives.ts";
import { HoldRecord } from "./records.ts";
import { StepCategory, StepSpec } from "./step.ts";

// Each byte in one part; `total` is their sum.
export const ProjectSize = Schema.Struct({
  // The main repository's .git folder.
  git: Bytes,
  // The rest of the main repository's folder, without its rebuildable
  // directories and the worktrees or repositories nested in it.
  workingTree: Bytes,
  // The linked worktrees' folders, without their rebuildable directories.
  worktrees: Bytes,
  // Rebuildable directories (node_modules, build output) in all of them.
  artifacts: Bytes,
  // The archive of the repository, if there is one; it is not in its folder.
  archive: Bytes,
  total: Bytes,
});
export type ProjectSize = typeof ProjectSize.Type;

export const ProjectWorktree = Schema.Struct({
  path: AbsolutePath,
  branch: Schema.NullOr(Schema.String),
  // Its own bytes, as counted in `size.worktrees`.
  bytes: Bytes,
});
export type ProjectWorktree = typeof ProjectWorktree.Type;

// A step a run over the project would plan now. `frees` counts each byte once
// across the project's steps, so the steps' `frees` add up to `reclaimableBytes`.
export const ProjectStep = Schema.Struct({
  subject: AbsolutePath,
  spec: StepSpec,
  category: StepCategory,
  consent: Schema.Boolean,
  description: Schema.String,
  frees: Bytes,
});
export type ProjectStep = typeof ProjectStep.Type;

export const ProjectSkipped = Schema.Struct({ path: AbsolutePath, reason: Schema.String });

export const ProjectDetail = Schema.Struct({
  // The main repository.
  path: AbsolutePath,
  name: Schema.String,
  takenAt: EpochSeconds,
  size: ProjectSize,
  reclaimableBytes: Bytes,
  worktrees: Schema.Array(ProjectWorktree),
  // Merged pull requests the planned steps act on.
  mergedPrs: NonNegativeInt,
  lastActivity: Schema.NullOr(EpochSeconds),
  steps: Schema.Array(ProjectStep),
  skipped: Schema.Array(ProjectSkipped),
  // Holds on the repository, its worktrees or its branches.
  holds: Schema.Array(HoldRecord),
});
export type ProjectDetail = typeof ProjectDetail.Type;
