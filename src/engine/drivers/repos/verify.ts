import { basename } from "node:path";
import { Effect, Schema } from "effect";
import type { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { RepoFacts } from "../../../domain/step.ts";
import type { ActionProposal } from "../../action.ts";
import {
  type Check,
  localBranchCheck,
  mergedWorktreeCheck,
  remoteBranchCheck,
} from "./branchChecks.ts";
import { nowSeconds } from "./context.ts";
import { recheckIgnored } from "./ignored.ts";
import { type ReposEnvApi, reposEnv } from "./env.ts";
import {
  ArtifactsFacts,
  Kind,
  LocalBranchFacts,
  REPOS,
  reposActions,
  RemoteBranchFacts,
  RootFacts,
  TrashFacts,
  WorktreeFacts,
} from "./model.ts";
import { isKept } from "./policy.ts";
import { decodeFacts } from "../../effects.ts";

const sameFacts = (planned: RepoFacts, now: RepoFacts) =>
  planned.lastActivity === now.lastActivity &&
  planned.head === now.head &&
  planned.dirty === now.dirty;

const factsHold = (env: ReposEnvApi, path: AbsolutePath, planned: RepoFacts): Check =>
  Effect.gen(function* () {
    if (!(yield* env.exists(path))) return "it no longer exists";
    const now = yield* env.git.facts(path);
    return sameFacts(planned, now) ? null : "it changed since it was planned";
  });

const notHeld = (env: ReposEnvApi, path: AbsolutePath, now: EpochSeconds): Check =>
  Effect.gen(function* () {
    const config = yield* env.config;
    return isKept(path, config, yield* env.holds(now)) ? "it is kept" : null;
  });

const heldOrChanged = (
  env: ReposEnvApi,
  path: AbsolutePath,
  facts: RepoFacts,
  now: EpochSeconds,
): Check =>
  Effect.gen(function* () {
    return (yield* notHeld(env, path, now)) ?? (yield* factsHold(env, path, facts));
  });

// The archive the original is trashed against must exist, match and verify.
const archiveHolds = (env: ReposEnvApi, path: AbsolutePath, planned: RepoFacts): Check =>
  Effect.gen(function* () {
    const made = (yield* env.archives).get(path);
    if (made === undefined) return "it has no archive";
    if (made.createdAt < planned.lastActivity) return "its archive is older than its last use";
    return yield* env.archiver.verify(made.file, basename(path), made.sha256).pipe(
      Effect.as(null),
      Effect.catchTag("CommandFailed", (error) =>
        Effect.succeed(`its archive does not verify: ${error.message}`),
      ),
    );
  });

// The repositories inside it it takes along (its other targets: nested.ts): none kept now, and
// none used after the archive that keeps them was made.
const nestedHold = (
  env: ReposEnvApi,
  action: ActionProposal,
  now: EpochSeconds,
  archived: boolean,
): Check =>
  Effect.gen(function* () {
    const made = (yield* env.archives).get(action.targets[0]);
    for (const path of action.targets.slice(1)) {
      if (yield* notHeld(env, path, now)) return `${basename(path)}, inside it, is kept`;
      if (!archived || !(yield* env.exists(path))) continue;
      const facts = yield* env.git.facts(path);
      if (made === undefined || facts.lastActivity > made.createdAt) {
        return `${basename(path)}, inside it, was used after its archive was made`;
      }
    }
    return null;
  });

const decode =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (action: ActionProposal) =>
    decodeFacts({ id: REPOS, actions: reposActions }, action, schema);

const target = (action: ActionProposal) => action.targets[0];

const checkOf = (env: ReposEnvApi, action: ActionProposal, now: EpochSeconds): Check => {
  const path = target(action);
  switch (action.kind) {
    case Kind.RemoveArtifacts:
    case Kind.RemoveDependencies:
      return decode(ArtifactsFacts)(action).pipe(
        Effect.flatMap((facts) => factsHold(env, facts.root, facts.facts)),
      );
    case Kind.GitGc:
      return decode(RootFacts)(action).pipe(
        Effect.flatMap(({ facts }) => factsHold(env, path, facts)),
      );
    case Kind.PruneWorktrees:
      return Effect.succeed(null);
    case Kind.Archive:
      return decode(RootFacts)(action).pipe(
        Effect.flatMap(({ facts }) => heldOrChanged(env, path, facts, now)),
      );
    case Kind.TrashRepo:
      return decode(RootFacts)(action).pipe(
        Effect.flatMap(({ facts }) => heldOrChanged(env, path, facts, now)),
        Effect.filterOrElse(
          (reason) => reason !== null,
          () => nestedHold(env, action, now, false),
        ),
      );
    case Kind.TrashOriginal:
      return decode(TrashFacts)(action).pipe(
        Effect.flatMap(({ facts }) =>
          heldOrChanged(env, path, facts, now).pipe(
            Effect.filterOrElse(
              (reason) => reason !== null,
              () => archiveHolds(env, path, facts),
            ),
          ),
        ),
        Effect.filterOrElse(
          (reason) => reason !== null,
          () => nestedHold(env, action, now, true),
        ),
      );
    case Kind.RemoveWorktree:
      return decode(WorktreeFacts)(action).pipe(
        Effect.flatMap((facts) =>
          facts.mergedPr === null
            ? heldOrChanged(env, path, facts.facts, now)
            : mergedWorktreeCheck(env, path, facts, now),
        ),
      );
    case Kind.DeleteLocalBranch:
      return decode(LocalBranchFacts)(action).pipe(
        Effect.flatMap((facts) => localBranchCheck(env, path, facts, now)),
      );
    case Kind.DeleteRemoteBranch:
      return decode(RemoteBranchFacts)(action).pipe(
        Effect.flatMap((facts) => remoteBranchCheck(env, path, facts, now)),
      );
    case Kind.TrashIgnored:
      return recheckIgnored(env, action);
    default:
      return Effect.succeed(`${action.kind} is not an action of the repos driver`);
  }
};

// A tool that failed is a reason not to run.
const unless = (error: { readonly message: string }) =>
  Effect.succeed(`it cannot be checked: ${error.message}`);

// Why the action must not run now; null when the facts still hold.
export const recheckRepos = (action: ActionProposal) =>
  Effect.gen(function* () {
    const env = yield* reposEnv;
    const now = yield* nowSeconds;
    return yield* checkOf(env, action, now).pipe(
      Effect.catchTags({ CommandFailed: unless, PullRequestsError: unless }),
    );
  });
