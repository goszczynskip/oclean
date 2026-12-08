// Without the host's word nothing is planned: git alone cannot tell a merged branch from one that was
// only pushed. Implementations (src/strategy/github/pullRequests.ts) are chosen in src/cli/layers.ts.
import { Context, Effect, Layer } from "effect";
import type { AbsolutePath, CommitSha, EpochSeconds, PrNumber } from "../domain/primitives.ts";
import { PullRequestsError } from "../errors.ts";
import { type Availability, unsupported } from "./availability.ts";

export interface MergedPull {
  readonly number: PrNumber;
  readonly url: string;
  // The branch the pull request was opened from, and the commit merged.
  readonly branch: string;
  readonly headRefOid: CommitSha;
  readonly mergedAt: EpochSeconds;
  // The branch it was merged into.
  readonly baseRefName: string;
}

// A pull request of any state, as a branch's badge shows it.
export interface PullRequestState {
  readonly number: PrNumber;
  readonly url: string;
  // The branch it was opened from.
  readonly branch: string;
  readonly state: "Open" | "Draft" | "Merged" | "Closed";
}

export interface PullRequestsApi {
  readonly id: string;
  readonly availability: Effect.Effect<Availability>;
  // The merged pull requests of the repository's code host opened from
  // `branch`, newest first.
  readonly merged: (
    repo: AbsolutePath,
    branch: string,
  ) => Effect.Effect<ReadonlyArray<MergedPull>, PullRequestsError>;
  // The repository's pull requests of every state, newest first (asked once
  // per command and repository).
  readonly states: (
    repo: AbsolutePath,
  ) => Effect.Effect<ReadonlyArray<PullRequestState>, PullRequestsError>;
}

export const unavailablePullRequests = (id: string, reason: string): PullRequestsApi => ({
  id,
  availability: unsupported(reason),
  merged: () => Effect.fail(new PullRequestsError({ host: id, message: reason })),
  states: () => Effect.fail(new PullRequestsError({ host: id, message: reason })),
});

export class PullRequests extends Context.Service<PullRequests, PullRequestsApi>()(
  "mac-cleanup/PullRequests",
) {
  static readonly none = (reason: string) =>
    Layer.succeed(PullRequests, unavailablePullRequests("none", reason));
}
