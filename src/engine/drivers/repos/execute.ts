// Rebuildable directories are removed for good (not to the Trash); archives are written, verified
// and recorded before an original may go; a remote branch is deleted only at the merged commit
// (--force-with-lease). Without a step (tests, an import) nothing is discarded and an archive is
// recorded as imported.
// Laws: tests/oracles/machine.oracle.test.ts (M4: discardChanges)
import { basename } from "node:path";
import { Effect, Schema } from "effect";
import type { ArchiveOrigin } from "../../../domain/records.ts";
import type { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import { noOutcome, type StepOutcome } from "../../../domain/step.ts";
import type { TrashedPath } from "../../../domain/outcome.ts";
import { CommandFailed } from "../../../errors.ts";
import type { ActionProposal } from "../../action.ts";
import { DriverError, type ExecuteContext } from "../../driver.ts";
import { decodeFacts, executeEffect } from "../../effects.ts";
import type { Host } from "../../host.ts";
import { artifactsOf } from "./artifacts.ts";
import { nowSeconds } from "./context.ts";
import { type ReposEnvApi, reposEnv } from "./env.ts";
import {
  ArtifactsFacts,
  Kind,
  LocalBranchFacts,
  REPOS,
  reposActions,
  RemoteBranchFacts,
  WorktreeFacts,
} from "./model.ts";
import { archiveFileFor } from "./policy.ts";

interface ExecuteOptions {
  readonly discardChanges: boolean;
  readonly origin: ArchiveOrigin;
}

const defaultOptions: ExecuteOptions = { discardChanges: false, origin: { _tag: "Import" } };

export const optionsOf = (context: ExecuteContext | undefined): ExecuteOptions =>
  context === undefined
    ? defaultOptions
    : {
        discardChanges: context.discardChanges,
        origin: { _tag: "Step", runId: context.runId, stepNo: context.stepNo },
      };

export const REMOTE_GONE = "the remote branch was already gone";

type Act = Effect.Effect<StepOutcome, CommandFailed | DriverError, Host>;

const decode = <A, I>(schema: Schema.Codec<A, I>, action: ActionProposal) =>
  decodeFacts({ id: REPOS, actions: reposActions }, action, schema);

const done = <E>(effect: Effect.Effect<unknown, E>) => effect.pipe(Effect.as(noOutcome));

const archive = (env: ReposEnvApi, repo: AbsolutePath, now: EpochSeconds, origin: ArchiveOrigin) =>
  Effect.gen(function* () {
    const config = yield* env.config;
    const file = archiveFileFor(repo, env.home, config, now);
    // Rebuildable directories still there (one that could not be removed)
    // stay out: the same ones RemoveArtifacts would remove.
    const leftovers = yield* artifactsOf(env, repo);
    const made = yield* env.archiver.create(repo, file, leftovers);
    yield* env.addArchive({
      file,
      repo,
      sha256: made.sha256,
      bytes: made.bytes,
      createdAt: now,
      origin,
    });
    return noOutcome;
  });

const trashOriginal = (env: ReposEnvApi, repo: AbsolutePath) =>
  Effect.gen(function* () {
    const archived = (yield* env.archives).get(repo);
    if (archived === undefined) {
      return yield* new CommandFailed({ command: "trash", message: "the archive is gone" });
    }
    yield* env.archiver.verify(archived.file, basename(repo), archived.sha256);
    return trashedOutcome(yield* env.trash(repo));
  });

// A repository in the Trash, and where: the run may empty it from there (workflows/emptyTrash.ts).
const trashedOutcome = (into: ReadonlyArray<TrashedPath>): StepOutcome =>
  into.length === 0 ? noOutcome : { ...noOutcome, trashed: into };

const deleteRemote = (env: ReposEnvApi, repo: AbsolutePath, action: ActionProposal) =>
  Effect.gen(function* () {
    const facts = yield* decode(RemoteBranchFacts, action);
    const now = yield* env.branches.remoteHead(repo, facts.remote, facts.branch);
    if (now === null) return { freed: null, note: REMOTE_GONE } satisfies StepOutcome;
    yield* env.branches.deleteRemote(repo, facts.remote, facts.branch, facts.head);
    return noOutcome;
  });

const act = (
  env: ReposEnvApi,
  action: ActionProposal,
  options: ExecuteOptions,
  now: EpochSeconds,
): Act => {
  const path = action.targets[0];
  switch (action.kind) {
    case Kind.RemoveArtifacts:
    case Kind.RemoveDependencies:
      return decode(ArtifactsFacts, action).pipe(
        Effect.flatMap((facts) =>
          done(
            Effect.forEach(facts.artifacts, (artifact) => env.removeTree(artifact.path), {
              discard: true,
            }),
          ),
        ),
      );
    case Kind.GitGc:
      return done(env.git.gc(path));
    case Kind.PruneWorktrees:
      return done(env.git.pruneWorktrees(path));
    case Kind.Archive:
      return archive(env, path, now, options.origin);
    case Kind.TrashOriginal:
      return trashOriginal(env, path);
    case Kind.TrashRepo:
      return Effect.map(env.trash(path), trashedOutcome);
    case Kind.RemoveWorktree:
      return decode(WorktreeFacts, action).pipe(
        Effect.flatMap((facts) =>
          done(env.git.removeWorktree(facts.mainRepo, path, options.discardChanges)),
        ),
      );
    case Kind.DeleteLocalBranch:
      return decode(LocalBranchFacts, action).pipe(
        Effect.flatMap((facts) => done(env.branches.deleteLocal(path, facts.branch))),
      );
    case Kind.DeleteRemoteBranch:
      return deleteRemote(env, path, action);
    case Kind.TrashIgnored:
      return executeEffect(REPOS, action);
    default:
      return Effect.fail(
        new DriverError({ driver: REPOS, message: `nothing to execute for ${action.kind}` }),
      );
  }
};

export const executeRepos = (action: ActionProposal, options: ExecuteOptions) =>
  Effect.gen(function* () {
    const env = yield* reposEnv;
    return yield* act(env, action, options, yield* nowSeconds);
  }).pipe(
    Effect.catchTag("CommandFailed", (error) =>
      Effect.fail(
        new DriverError({ driver: REPOS, message: `${error.command}: ${error.message}` }),
      ),
    ),
  );
