// Available when `gh` is installed and logged in (asked once per process). One `gh pr list --state
// all` per repository (up to LIST_LIMIT, run in the repository so `gh` picks its GitHub remote); a
// repository with more lists its merged ones (MERGED_LIMIT), and one with more still is asked branch
// by branch (`--state merged --head <branch>`), so no branch is judged on a partial list.
import { Effect, Layer, Schema } from "effect";
import { CommandFailed, PullRequestsError } from "../../errors.ts";
import { CommitSha, EpochSeconds, PrNumber } from "../../domain/primitives.ts";
import { exec } from "../../system/exec.ts";
import { once } from "../../system/once.ts";
import type { Availability } from "../availability.ts";
import { type MergedPull, PullRequests, type PullRequestState } from "../PullRequests.ts";

const HOST = "github";

// The most pull requests of every state listed for a repository at once.
export const LIST_LIMIT = 300;
// The most merged ones listed when there are more than that.
export const MERGED_LIMIT = 1000;
// The most a branch's own query lists.
const BRANCH_LIMIT = 20;

// What `gh pr list --json number,url,headRefOid,mergedAt,baseRefName` prints.
const GhPull = Schema.Struct({
  number: PrNumber,
  url: Schema.String,
  headRefOid: CommitSha,
  mergedAt: Schema.DateFromString,
  baseRefName: Schema.String,
});
const decodePulls = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(GhPull)));

const FIELDS = "number,url,headRefOid,mergedAt,baseRefName";

// The same for every state, with the branch each was opened from; only a
// merged one has `mergedAt`.
const GhListed = Schema.Struct({
  ...GhPull.fields,
  mergedAt: Schema.NullOr(Schema.DateFromString),
  headRefName: Schema.String,
  state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
  isDraft: Schema.optionalKey(Schema.Boolean),
});
type ListedPull = typeof GhListed.Type;
const decodeListed = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(GhListed)));

const LISTED_FIELDS = `${FIELDS},headRefName,state,isDraft`;

const missing = (hint: string): Availability => ({ _tag: "Missing", hint });

// `gh version 2.62.0 (2024-11-14)` and a release URL: the version is the third word.
const versionOf = (out: string) => out.trim().split(/\s+/)[2] ?? "unknown";

const availabilityOfGh: Effect.Effect<Availability> = Effect.gen(function* () {
  const version = yield* exec("gh", ["--version"]).pipe(Effect.option);
  if (version._tag === "None") return missing("install the GitHub CLI: brew install gh");
  const login = yield* exec("gh", ["auth", "status"]).pipe(Effect.option);
  if (login._tag === "None") return missing("log in to GitHub: gh auth login");
  return { _tag: "Available", version: versionOf(version.value) };
});

const epochOf = (date: Date) => EpochSeconds.make(Math.floor(date.getTime() / 1000));

const toPull =
  (branch: string) =>
  (pull: typeof GhPull.Type): MergedPull => ({
    number: pull.number,
    url: pull.url,
    branch,
    headRefOid: pull.headRefOid,
    mergedAt: epochOf(pull.mergedAt),
    baseRefName: pull.baseRefName,
  });

const asCommand = (error: { readonly message: string }) =>
  new CommandFailed({ command: "gh pr list", message: error.message });

// What `gh pr list --state merged --head <branch>` printed, newest first.
export const parseMergedPulls = (branch: string, out: string) =>
  decodePulls(out).pipe(
    Effect.map((pulls) => pulls.map(toPull(branch)).toSorted((a, b) => b.mergedAt - a.mergedAt)),
    Effect.mapError(asCommand),
  );

const failure = (error: { readonly message: string }) =>
  new PullRequestsError({ host: HOST, message: error.message });

const ghPrList = (repo: string, args: ReadonlyArray<string>) =>
  exec("gh", ["pr", "list", ...args], undefined, repo);

const mergedOf = (repo: string, branch: string) =>
  ghPrList(repo, [
    "--state",
    "merged",
    "--head",
    branch,
    "--limit",
    `${BRANCH_LIMIT}`,
    "--json",
    FIELDS,
  ]).pipe(Effect.flatMap((out) => parseMergedPulls(branch, out)));

// Every pull request of the repository, and whether that is all of them.
export interface Listing {
  readonly pulls: ReadonlyArray<ListedPull>;
  readonly complete: boolean;
}

export const parseListing = (out: string, limit: number) =>
  decodeListed(out).pipe(
    Effect.map((pulls): Listing => ({ pulls, complete: pulls.length < limit })),
    Effect.mapError(asCommand),
  );

const listingOf = (repo: string, state: "all" | "merged", limit: number) =>
  ghPrList(repo, ["--state", state, "--limit", `${limit}`, "--json", LISTED_FIELDS]).pipe(
    Effect.flatMap((out) => parseListing(out, limit)),
  );

// The branch's merged pull requests out of the repository's whole list,
// newest first, as many as its own query would list.
export const pullsOfBranch = (listing: Listing, branch: string): ReadonlyArray<MergedPull> =>
  listing.pulls
    .flatMap((pull) =>
      pull.headRefName === branch && pull.state === "MERGED" && pull.mergedAt !== null
        ? [toPull(branch)({ ...pull, mergedAt: pull.mergedAt })]
        : [],
    )
    .toSorted((a, b) => b.mergedAt - a.mergedAt)
    .slice(0, BRANCH_LIMIT);

const STATE_WORDS = { OPEN: "Open", CLOSED: "Closed", MERGED: "Merged" } as const;

// Each pull request's state, as the listing has it.
export const statesOf = (listing: Listing): ReadonlyArray<PullRequestState> =>
  listing.pulls.map((pull) => ({
    number: pull.number,
    url: pull.url,
    branch: pull.headRefName,
    state: pull.state === "OPEN" && pull.isDraft === true ? "Draft" : STATE_WORDS[pull.state],
  }));

const make = Effect.gen(function* () {
  const availability = yield* Effect.cached(availabilityOfGh);
  const listings = once<Listing, CommandFailed>();
  const mergedListings = once<Listing, CommandFailed>();
  const listed = (repo: string) => listings(repo, listingOf(repo, "all", LIST_LIMIT));
  // Every merged one, from the whole list when it is whole, else listed apart.
  const mergedListed = (repo: string) =>
    listed(repo).pipe(
      Effect.flatMap((listing) =>
        listing.complete
          ? Effect.succeed(listing)
          : mergedListings(repo, listingOf(repo, "merged", MERGED_LIMIT)),
      ),
    );
  const merged = (repo: string, branch: string) =>
    mergedListed(repo).pipe(
      Effect.flatMap((listing) =>
        listing.complete ? Effect.succeed(pullsOfBranch(listing, branch)) : mergedOf(repo, branch),
      ),
      Effect.mapError(failure),
    );
  const states = (repo: string) =>
    listed(repo).pipe(
      Effect.map((listing) => statesOf(listing)),
      Effect.mapError(failure),
    );
  return { id: HOST, availability, merged, states };
});

export const githubPullRequests = Layer.effect(PullRequests, make);
