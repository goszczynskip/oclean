// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { stepCategoryOfDriver } from "../engine/categories.ts";
import { DriverAction, DriverChore, type DriverStepSpec } from "../engine/stepBridge.ts";
import { Blocker } from "./blocker.ts";
import { StepOutcome } from "./outcome.ts";
import { AbsolutePath, CommitSha, EpochSeconds, PrNumber, RunId, StepNo } from "./primitives.ts";

// What was true of a repository or worktree when the repos driver planned a
// step on it. The step runs only if this is still true when it is about to run.
export const RepoFacts = Schema.Struct({
  lastActivity: EpochSeconds,
  head: Schema.NullOr(CommitSha),
  dirty: Schema.Boolean,
  // How many paths `git status` lists (uncommitted or untracked); missing in
  // steps planned before it was kept.
  changes: Schema.optionalKey(Schema.Int),
});
export type RepoFacts = typeof RepoFacts.Type;

// Whether a repository's commits exist somewhere else.
export const Safety = Schema.Struct({
  hasRemote: Schema.Boolean,
  unpushedCommits: Schema.Int,
});
export type Safety = typeof Safety.Type;

// A pull request on the code host, as a step names it.
export const PrRef = Schema.Struct({ number: PrNumber, url: Schema.String });
export type PrRef = typeof PrRef.Type;

// A merged pull request whose branch a worktree had checked out; the head is
// the commit the code host merged.
export const MergedPr = Schema.Struct({
  number: PrNumber,
  url: Schema.String,
  headRefOid: CommitSha,
});
export type MergedPr = typeof MergedPr.Type;

// What a step is about, for grouping and for measuring the disk. A driver's
// step is in its driver's category, derived and never stored.
export const StepCategory = Schema.Literals([
  "Repos",
  "Worktrees",
  "Apps",
  "Caches",
  "Docker",
  "Simulators",
  "Artifacts",
  // Xcode's device data, device support files, toolchains, build products.
  "DevTools",
  // Package managers' stores and caches outside the cache cleaner's reach.
  "Packages",
  // Installed versions of language runtimes.
  "Runtimes",
  // Local AI models.
  "Models",
  // This program's own archives of repositories.
  "Archives",
  // The startup volume beyond everything measured: macOS, its other volumes
  // and what lies outside the folders looked at. Never freed.
  "System",
  // Cloud folders (File Provider domains, iCloud Drive).
  "Cloud",
  // Apple's own data in the home folder: Messages, Mail, Photos, logs.
  "AppleData",
  // What no driver claims in the folders looked at: the owner's files and
  // data nobody named yet.
  "Unknown",
  // Homebrew's downloads, old versions and service logs.
  "Homebrew",
  // What developer tools keep besides caches (OpenCode, AI agents, editors).
  "DevToolData",
  // ~/Downloads: installers already used and files left alone.
  "Downloads",
]);
export type StepCategory = typeof StepCategory.Type;
export const stepCategories = StepCategory.literals;

export const StepSpec = Schema.Union([
  // What a driver of the engine proposed (engine/stepBridge.ts): an action
  // waiting for consent, or a chore that runs at once.
  DriverAction,
  DriverChore,
]);
export type StepSpec = typeof StepSpec.Type;
export type StepKind = StepSpec["_tag"];

// What each kind is to the state machine: a chore runs at once, an action
// waits for the owner's consent.
export const stepKinds = {
  automatic: ["DriverChore"],
  consent: ["DriverAction"],
} as const satisfies Record<string, ReadonlyArray<StepKind>>;

const consentKinds: ReadonlyArray<StepKind> = stepKinds.consent;

// Whether a step of `kind` waits for the owner when planned.
export const plannedWithConsent = (kind: StepKind) => consentKinds.includes(kind);

// Whether the step waited, or waits, for the owner's consent before it acts.
export const needsConsent = (spec: StepSpec): boolean => plannedWithConsent(spec._tag);

// A step is in its driver's category.
export const categoryOf = (spec: StepSpec): StepCategory => stepCategoryOfDriver(spec.driver);

// A step's action: its driver's kind.
export const actionOf = (spec: StepSpec): string => spec.kind;

// One planned step, before it is stored: always a driver's.
export interface PlannedStep {
  readonly subject: AbsolutePath;
  readonly spec: DriverStepSpec;
}

// The owner's consent, recorded on the step it was given for.
// What the owner decided for a step that waits for consent. Only Trash acts
// on the step itself; the others take it out of the run when the run goes on:
// kept for a while or for good, or put off to a later run.
export const Decision = Schema.Literals(["Trash", "Keep30", "Keep90", "KeepForever", "Later"]);
export type Decision = typeof Decision.Type;
export const decisions = Decision.literals;

export const Approval = Schema.Struct({
  at: EpochSeconds,
  discardChanges: Schema.Boolean,
  decision: Decision,
  // The owner confirmed that it removes something for good (a Destructive
  // step, domain/safety.ts); without it (missing: not confirmed) such a step
  // never runs.
  confirmDestructive: Schema.optionalKey(Schema.Boolean),
});
export type Approval = typeof Approval.Type;

export const WithdrawReason = Schema.Literals(["Kept", "Aborted", "Postponed"]);
export type WithdrawReason = typeof WithdrawReason.Type;

export { measured, noOutcome, reported, StepOutcome } from "./outcome.ts";

export const StepState = Schema.Union([
  Schema.TaggedStruct("Pending", {}),
  Schema.TaggedStruct("Proposed", {}),
  Schema.TaggedStruct("Approved", { approval: Approval }),
  // Its driver is checking it right before it acts.
  Schema.TaggedStruct("Verifying", { approval: Schema.NullOr(Approval) }),
  Schema.TaggedStruct("Executing", {
    approval: Schema.NullOr(Approval),
    startedAt: EpochSeconds,
  }),
  Schema.TaggedStruct("Done", {
    approval: Schema.NullOr(Approval),
    startedAt: EpochSeconds,
    finishedAt: EpochSeconds,
    outcome: StepOutcome,
  }),
  Schema.TaggedStruct("Failed", {
    approval: Schema.NullOr(Approval),
    startedAt: EpochSeconds,
    finishedAt: EpochSeconds,
    error: Schema.String,
  }),
  Schema.TaggedStruct("Invalidated", {
    approval: Schema.NullOr(Approval),
    finishedAt: EpochSeconds,
    reason: Schema.String,
  }),
  // Something is in its way that the owner can deal with (an app open, a
  // simulator booted): it waits for their answer (domain/ask.ts), while the
  // rest of the run goes on.
  Schema.TaggedStruct("Held", {
    approval: Approval,
    reason: Schema.String,
    blocker: Blocker,
  }),
  Schema.TaggedStruct("Withdrawn", {
    approval: Schema.NullOr(Approval),
    finishedAt: EpochSeconds,
    reason: WithdrawReason,
  }),
]);
export type StepState = typeof StepState.Type;
export type StateTag = StepState["_tag"];

export const Step = Schema.Struct({
  runId: RunId,
  no: StepNo,
  subject: AbsolutePath,
  spec: StepSpec,
  state: StepState,
});
export type Step = typeof Step.Type;
