// One service with a narrow interface, provided with the engine (src/cli/layers.ts) as part of
// every driver's environment.
import { Places, type PlacesApi } from "../../../system/Places.ts";
import { mediaOf } from "../manifest.ts";
import { Context, Effect, Layer } from "effect";
import type { Sources } from "../../../domain/configFile.ts";
import type { CommandFailed } from "../../../errors.ts";
import type { TrashedPath } from "../../../domain/outcome.ts";
import type { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { ArchiveRecord, HoldRecord, NewArchive } from "../../../domain/records.ts";
import { PullRequests, type PullRequestsApi } from "../../../strategy/PullRequests.ts";
import { Archiver, type ArchiverApi } from "../../../system/Archiver.ts";
import { Branches, type BranchesApi } from "../../../system/Branches.ts";
import { Disk, type FoundRepo } from "../../../system/Disk.ts";
import { Git, type GitApi } from "../../../system/Git.ts";
import { Place } from "../../../system/Place.ts";
import { Settings } from "../../../system/Settings.ts";
import { Store } from "../../../store/Store.ts";
import { DriverError, type SurveyContext } from "../../driver.ts";
import type { RunScope } from "../../../domain/records.ts";
import { DriverId } from "../../ids.ts";
import { SKIP_DIRS } from "./policy.ts";
import type { ReposConfig } from "./section.ts";

type Fx<A> = Effect.Effect<A, DriverError>;

export interface ReposEnvApi {
  readonly home: AbsolutePath;
  // config.json `repos` as it is in force now (drivers/manifest.ts: the repos and archives
  // drivers read that section), and the daily switches every driver shares.
  readonly config: Effect.Effect<ReposConfig>;
  readonly sources: Effect.Effect<Sources>;
  readonly holds: (now: EpochSeconds) => Fx<ReadonlyArray<HoldRecord>>;
  readonly archives: Fx<ReadonlyMap<AbsolutePath, ArchiveRecord>>;
  readonly lastGc: Fx<ReadonlyMap<string, EpochSeconds>>;
  readonly addArchive: (archive: NewArchive) => Fx<void>;
  readonly deleteArchive: (file: AbsolutePath, at: EpochSeconds) => Fx<void>;
  // The repositories under the scan roots (main and linked ones).
  readonly findRepos: Effect.Effect<ReadonlyArray<FoundRepo>>;
  readonly exists: (path: AbsolutePath) => Effect.Effect<boolean>;
  readonly git: GitApi;
  readonly branches: BranchesApi;
  readonly pulls: PullRequestsApi;
  readonly archiver: ArchiverApi;
  // Removes a folder for good (rebuildable directories), or moves it to the Trash.
  readonly removeTree: (path: AbsolutePath) => Effect.Effect<void, CommandFailed>;
  readonly trash: (path: AbsolutePath) => Effect.Effect<ReadonlyArray<TrashedPath>, CommandFailed>;
}

const STORE = DriverId.make("repos");

const stored = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>): Fx<A> =>
  effect.pipe(
    Effect.mapError((error) => new DriverError({ driver: STORE, message: error.message })),
  );

// The roots the owner named that are on a medium the repositories' driver works on; another one is
// refused, saying so (system/Places.ts), never scanned.
const scannedRoots = (places: PlacesApi, roots: ReadonlyArray<AbsolutePath>) =>
  roots.filter(
    (root) =>
      places.refuseRoot(root, {
        label: "Repositories",
        media: mediaOf("repos"),
        key: "repos.roots",
      }) === null,
  );

const make = Effect.gen(function* () {
  const settings = yield* Settings;
  const { home } = yield* Place;
  const store = yield* Store;
  const disk = yield* Disk;
  const places = yield* Places;
  return {
    home,
    config: Effect.sync(() => settings.config.repos),
    sources: Effect.sync(() => settings.config.sources),
    holds: (now) => stored(store.activeHolds(now)),
    archives: stored(store.presentArchives),
    lastGc: stored(store.lastGc),
    addArchive: (archive) => stored(store.addArchive(archive)),
    deleteArchive: (file, at) => stored(store.deleteArchive(file, at)).pipe(Effect.asVoid),
    findRepos: Effect.suspend(() =>
      disk.findRepos(scannedRoots(places, settings.config.repos.roots), SKIP_DIRS),
    ),
    exists: disk.exists,
    git: yield* Git,
    branches: yield* Branches,
    pulls: yield* PullRequests,
    archiver: yield* Archiver,
    removeTree: disk.removeTree,
    trash: disk.trash,
  } satisfies ReposEnvApi;
});

export class ReposEnv extends Context.Service<ReposEnv, ReposEnvApi>()(
  "mac-cleanup/engine/ReposEnv",
) {
  static readonly layer = Layer.effect(ReposEnv, make);
}

// What the run looks at: the survey's scope, everything when it has none.
export const scopeOf = (survey: SurveyContext): RunScope => survey.scope ?? { _tag: "All" };

export const reposEnv = ReposEnv.useSync((env) => env);

// git is how the drivers see repositories; the env is always provided.
export const envAvailability = Effect.succeed({ _tag: "Available", version: "git" } as const);
