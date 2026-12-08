// An app is held by its bundle id, so moving or renaming it keeps the hold.
// Laws: tests/oracles/runs.oracle.test.ts (K1)
import { basename, dirname } from "node:path";
import { Effect, Match } from "effect";
import { Refused } from "../errors.ts";
import { nowSeconds } from "../system/clock.ts";
import { recover } from "../run/drive.ts";
import { Archiver } from "../system/Archiver.ts";
import { Disk } from "../system/Disk.ts";
import { Lock } from "../system/Lock.ts";
import { Store } from "../store/Store.ts";
import { AbsolutePath, type BundleId, EpochSeconds } from "../domain/primitives.ts";
import {
  type KeepTarget,
  keepTargetOf,
  type KeyedHoldKind,
  sameTarget,
} from "../domain/keepTarget.ts";
import type { ArchiveRecord, HoldOrigin } from "../domain/records.ts";
import type { Step } from "../domain/step.ts";

export type HoldFor =
  | { readonly _tag: "For"; readonly seconds: number }
  | { readonly _tag: "Until"; readonly at: EpochSeconds }
  | { readonly _tag: "Forever" };

export interface Kept {
  readonly path: AbsolutePath;
  readonly until: EpochSeconds | null;
  readonly restoredFrom: AbsolutePath | null;
  readonly archiveDeleted: boolean;
  readonly withdrawn: number;
}

// An app to keep: its identity, and how the owner knows it.
export interface AppToKeep {
  readonly bundleId: BundleId;
  readonly label: string | null;
  readonly path: AbsolutePath | null;
}

export interface KeptApp extends AppToKeep {
  readonly until: EpochSeconds | null;
  readonly withdrawn: number;
}

// Anything else, by its kind and key (see keepTarget.ts).
export interface KeyedToKeep {
  readonly kind: KeyedHoldKind;
  readonly key: string;
  readonly label: string | null;
}

export interface KeptKeyed extends KeyedToKeep {
  readonly until: EpochSeconds | null;
  readonly withdrawn: number;
}

const untilOf = (hold: HoldFor, now: EpochSeconds): Effect.Effect<EpochSeconds | null, Refused> =>
  Match.valueTags(hold, {
    Forever: () => Effect.succeed(null),
    For: ({ seconds }) => Effect.succeed(EpochSeconds.make(now + seconds)),
    Until: ({ at }) =>
      at > now
        ? Effect.succeed(at)
        : Effect.fail(new Refused({ message: "--until must be in the future" })),
  });

const restore = (path: AbsolutePath, archive: ArchiveRecord | undefined) =>
  Effect.gen(function* () {
    if (archive === undefined) {
      return yield* new Refused({ message: `${path} does not exist and has no archive` });
    }
    const archiver = yield* Archiver;
    yield* archiver.verify(archive.file, basename(path), archive.sha256);
    yield* archiver.extract(archive.file, AbsolutePath.make(dirname(path)));
    return archive.file;
  });

const isOpen = (step: Step) => step.state._tag === "Proposed" || step.state._tag === "Approved";

// Steps of the open runs (the newest of each scope) that would remove what is
// now kept: those whose keep target is `kept`.
const withdrawOpenSteps = (kept: KeepTarget, at: EpochSeconds) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const runs = yield* store.newestRunIds;
    const steps = (yield* Effect.forEach(runs, (run) => store.steps(run))).flat();
    const open = steps.filter(
      (step) => isOpen(step) && sameTarget(keepTargetOf(step.subject, step.spec), kept),
    );
    yield* Effect.forEach(
      open,
      (step) => store.move(step, { _tag: "withdraw", at, reason: "Kept" }),
      { discard: true },
    );
    return open.length;
  });

// Keeps the repository at `path`; the caller holds the lock.
export const keepRepoLocked = (path: AbsolutePath, hold: HoldFor, origin: HoldOrigin) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const now = yield* nowSeconds;
    const until = yield* untilOf(hold, now);
    const archive = (yield* store.presentArchives).get(path);
    const exists = yield* (yield* Disk).exists(path);
    const restoredFrom = exists ? null : yield* restore(path, archive);
    yield* store.addRepoHold(path, origin, now, until);
    const deleteArchive = until === null && archive !== undefined;
    if (deleteArchive) {
      yield* (yield* Archiver).remove(archive.file);
      yield* store.deleteArchive(archive.file, now);
    }
    const withdrawn = yield* withdrawOpenSteps({ _tag: "Repo", path }, now);
    return { path, until, restoredFrom, archiveDeleted: deleteArchive, withdrawn } satisfies Kept;
  });

// Keeps an app by its bundle id; the caller holds the lock.
export const keepAppLocked = (app: AppToKeep, hold: HoldFor, origin: HoldOrigin) =>
  Effect.gen(function* () {
    const now = yield* nowSeconds;
    const until = yield* untilOf(hold, now);
    yield* (yield* Store).addAppHold({ ...app, origin, at: now, until });
    const withdrawn = yield* withdrawOpenSteps(
      { _tag: "App", bundleId: app.bundleId, path: app.path },
      now,
    );
    return { ...app, until, withdrawn } satisfies KeptApp;
  });

// Keeps a branch or a driver's action by its key;
// the caller holds the lock.
export const keepKeyedLocked = (target: KeyedToKeep, hold: HoldFor, origin: HoldOrigin) =>
  Effect.gen(function* () {
    const now = yield* nowSeconds;
    const until = yield* untilOf(hold, now);
    yield* (yield* Store).addKeyedHold({ ...target, origin, at: now, until });
    const withdrawn = yield* withdrawOpenSteps(
      { _tag: "Keyed", kind: target.kind, key: target.key, label: target.label ?? target.key },
      now,
    );
    return { ...target, until, withdrawn } satisfies KeptKeyed;
  });

const underLock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* (yield* Lock).acquire;
      yield* recover;
      return yield* effect;
    }),
  );

export const keepRepo = (path: AbsolutePath, hold: HoldFor, origin: HoldOrigin = "Cli") =>
  underLock(keepRepoLocked(path, hold, origin));

export const keepApp = (app: AppToKeep, hold: HoldFor, origin: HoldOrigin = "Cli") =>
  underLock(keepAppLocked(app, hold, origin));

export const releaseRepo = (path: AbsolutePath) =>
  underLock(
    Effect.gen(function* () {
      const released = yield* (yield* Store).releaseRepoHold(path, yield* nowSeconds);
      if (!released) return yield* new Refused({ message: `${path} is not kept` });
      return { path };
    }),
  );

export const releaseApp = (bundleId: BundleId) =>
  underLock(
    Effect.gen(function* () {
      const released = yield* (yield* Store).releaseAppHold(bundleId, yield* nowSeconds);
      if (!released) return yield* new Refused({ message: `${bundleId} is not kept` });
      return { bundleId };
    }),
  );
