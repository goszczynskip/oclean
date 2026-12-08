// An archive goes at once when its repository was used after it was made; otherwise only by the
// owner's hand.
import { basename } from "node:path";
import { Effect, Schema } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import { noOutcome } from "../../../domain/step.ts";
import type { ArchiveRecord, RunScope } from "../../../domain/records.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import {
  type Driver,
  DriverError,
  type FactsSchema,
  type OwnedView,
  type SurveyContext,
} from "../../driver.ts";
import { decodeFacts, verifyWith } from "../../effects.ts";
import { ActionKind, OwnerKey } from "../../ids.ts";
import { ownerOf } from "../../ownership.ts";
import { coversOf, nowSeconds } from "../repos/context.ts";
import { envAvailability, type ReposEnvApi, reposEnv, scopeOf } from "../repos/env.ts";
import { encoded, isScanned, knownFrees, proposal, REPOS } from "../repos/model.ts";
import { archiveIsStale } from "../repos/policy.ts";
import { identityOf } from "../manifest.ts";

const IDENTITY = identityOf("archives");
const ID = IDENTITY.id;
const DeleteArchive = ActionKind.make("DeleteArchive");
const DeleteArchiveFacts = Schema.Struct({ archiveFile: AbsolutePath, repo: AbsolutePath });

const OWNER: OwnerRef = {
  driver: ID,
  key: OwnerKey.make("archives"),
  label: "Repository archives",
};

const claimOf = (path: AbsolutePath, facet: string, said: string): Claim => ({
  path,
  owner: OWNER,
  strength: "Exact",
  evidence: [{ _tag: "ToolReported", command: "config.json repos.archive_dir", said }],
  facet,
  boundary: null,
});

const discover = (env: ReposEnvApi) =>
  Effect.gen(function* () {
    const { archiveDir } = yield* env.config;
    if (!(yield* env.exists(archiveDir))) return [];
    const records = [...(yield* env.archives).values()];
    const present = yield* Effect.filter(records, (record) => env.exists(record.file));
    return [
      claimOf(archiveDir, "Folder", archiveDir),
      ...present.map((record) => claimOf(record.file, "Archive", record.repo)),
    ];
  });

const deleteArchive = (record: ArchiveRecord) =>
  proposal({
    owner: OWNER,
    kind: DeleteArchive,
    targets: [record.file],
    effect: { _tag: "ToolCommand", argv: ["rm", "-f", record.file], cwd: null },
    risk: "Low",
    regenerates: "Rebuilt",
    frees: knownFrees(record.bytes),
    facts: encoded(DeleteArchiveFacts, { archiveFile: record.file, repo: record.repo }),
    guards: [{ _tag: "NotProtected", paths: [record.file] }],
    consent: "Automatic",
    why: `${basename(record.repo)} was used after ${basename(record.file)} was made; the archive no longer matches it.`,
  });

// Only for repositories the scan found, in the run's scope, as before.
const staleArchive = (env: ReposEnvApi, owned: OwnedView, scope: RunScope, record: ArchiveRecord) =>
  Effect.gen(function* () {
    const repo = ownerOf(owned.map, record.repo);
    const found = repo?.path === record.repo && repo.owner.driver === REPOS && isScanned(repo);
    if (!found || !coversOf(scope, owned.map)(record.repo)) return [];
    const facts = yield* env.git.facts(record.repo).pipe(Effect.option);
    if (facts._tag === "None" || !archiveIsStale(record, facts.value)) return [];
    return [deleteArchive(record)];
  });

const propose = (owned: OwnedView, survey: SurveyContext) =>
  Effect.gen(function* () {
    const env = yield* reposEnv;
    const records = [...(yield* env.archives).values()];
    const mine = records.filter((record) =>
      owned.claims.some(({ claim }) => claim.path === record.file),
    );
    const proposed = yield* Effect.forEach(mine, (record) =>
      staleArchive(env, owned, scopeOf(survey), record),
    );
    return proposed.flat() satisfies ReadonlyArray<ActionProposal>;
  });

const failed = (error: { readonly message: string }) =>
  new DriverError({ driver: ID, message: error.message });

const facts = (action: ActionProposal) => decodeFacts(ID, action, DeleteArchiveFacts);

// The store still has this very archive for the repository.
const recheck = (action: ActionProposal) =>
  Effect.gen(function* () {
    const env = yield* reposEnv;
    const { archiveFile, repo } = yield* facts(action);
    const made = (yield* env.archives).get(repo);
    return made?.file === archiveFile ? null : "the archive is already gone";
  });

const execute = (action: ActionProposal) =>
  Effect.gen(function* () {
    const env = yield* reposEnv;
    const { archiveFile } = yield* facts(action);
    yield* env.archiver.remove(archiveFile).pipe(Effect.mapError(failed));
    yield* env.deleteArchive(archiveFile, yield* nowSeconds);
    return noOutcome;
  });

export const archivesDriver: Driver = {
  ...IDENTITY,
  platforms: ["darwin", "linux"],
  actions: new Map<ActionKind, FactsSchema>([[DeleteArchive, DeleteArchiveFacts]]),
  availability: envAvailability,
  discover: () => reposEnv.pipe(Effect.flatMap(discover)),
  propose,
  verify: (action, context) => verifyWith(action, context, recheck(action)),
  execute,
};
