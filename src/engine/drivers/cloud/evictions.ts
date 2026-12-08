// Never ticked: offline, an evicted file cannot be opened. Where the CloudEvictor cannot evict (no
// compiler) a File Provider folder is reported instead; iCloud Drive's are offered either way
// (`brctl evict` stands in there).
import { join, relative } from "node:path";
import { Effect, Schema } from "effect";
import { type AbsolutePath, Bytes, EpochSeconds } from "../../../domain/primitives.ts";
import { measured, type StepOutcome } from "../../../domain/step.ts";
import { actionId, type ActionProposal } from "../../action.ts";
import type { OwnedView } from "../../driver.ts";
import { CloudEvictor, summaryOf } from "../../evictor.ts";
import { ActionKind } from "../../ids.ts";
import { type Held, nonEmpty, notice } from "../shared/proposals.ts";
import { decimal } from "./dataless.ts";
import { idleFiles, type LocalFile } from "./idle.ts";
import { ICLOUD } from "./roots.ts";

export const Evict = ActionKind.make("EvictDownloads");
// `files` and `idleDays` are missing in steps planned before idle evictions.
export const EvictFacts = Schema.Struct({
  plannedAt: EpochSeconds,
  files: Schema.optionalKey(Schema.Int),
  idleDays: Schema.optionalKey(Schema.Int),
});

export interface Idle {
  readonly days: number;
  readonly now: EpochSeconds;
}

const sumOf = (files: ReadonlyArray<LocalFile>) =>
  files.reduce((total, file) => total + file.bytes, 0);

const plural = (count: number) => (count === 1 ? "1 file" : `${count} files`);

const nameOf = (path: AbsolutePath) => path.split("/").at(-1) ?? path;

const evictionOf = (
  owned: OwnedView,
  target: AbsolutePath,
  files: ReadonlyArray<LocalFile>,
  idle: Idle,
): ActionProposal | null => {
  const paths = nonEmpty(files.map((file) => file.path));
  if (paths === null) return null;
  const where = owned.owner.label;
  return {
    id: actionId(owned.owner, Evict, target),
    owner: owned.owner,
    kind: Evict,
    targets: [target],
    effect: { _tag: "Evict", paths },
    risk: "Low",
    regenerates: "Redownloaded",
    frees: { _tag: "Known", bytes: Bytes.make(sumOf(files)) },
    facts: { plannedAt: idle.now, files: paths.length, idleDays: idle.days },
    guards: [
      { _tag: "CloudSynced", paths },
      { _tag: "NoOpenHandles", paths },
      { _tag: "NotModifiedSince", paths, since: idle.now },
    ],
    consent: "Required",
    why: `${plural(paths.length)} in ${nameOf(target)} untouched for ${idle.days} days or more: keep them in ${where} only; frees ${decimal(sumOf(files))} on this Mac now.`,
    preselect: false,
    details: `Each file stays in ${where} and downloads again when it is opened (that needs a network). Files kept downloaded, not yet uploaded, open or changed since are left alone. macOS may already count these bytes as purgeable.`,
  };
};

// The idle local copies of one top-level iCloud Drive item, evicted together.
export const icloudEviction = (owned: OwnedView, one: Held, idle: Idle) =>
  Effect.gen(function* () {
    if (one.own.bytes === 0 && one.own.complete) return null;
    const files = (yield* idleFiles(one.claim.path, idle.days, idle.now)) ?? [];
    return evictionOf(owned, one.claim.path, files, idle);
  });

// The folder right below `root` a file is in (or the file itself).
const topOf = (root: AbsolutePath, file: AbsolutePath) =>
  join(root, relative(root, file).split("/")[0] ?? "") as AbsolutePath;

const reported =
  (owned: OwnedView, folder: AbsolutePath, inside: ReadonlyArray<LocalFile>) =>
  (idle: Idle, why: string) =>
    notice({
      owner: owned.owner,
      target: folder,
      detail: "idle",
      hint: `${decimal(sumOf(inside))} in ${plural(inside.length)} untouched for ${idle.days} days or more is kept on this Mac too: select them in Finder → Remove Download (or ${owned.owner.label}'s Free up space) to keep them in the cloud only. This program cannot: ${why}.`,
      open: folder,
      regenerates: "Redownloaded",
      frees: { _tag: "Known", bytes: Bytes.make(sumOf(inside)) },
      facts: { files: inside.length, idleDays: idle.days },
    });

// A File Provider domain's idle local copies, per top-level folder: evicted,
// or reported when nothing here can evict them.
export const providerEvictions = (owned: OwnedView, root: Held, idle: Idle) =>
  Effect.gen(function* () {
    if (owned.owner.key === ICLOUD.key) return [];
    const files = (yield* idleFiles(root.claim.path, idle.days, idle.now)) ?? [];
    if (files.length === 0) return [];
    const ready = yield* (yield* CloudEvictor).readiness;
    const byFolder = Map.groupBy(files, (file) => topOf(root.claim.path, file.path));
    return [...byFolder].flatMap(([folder, inside]) => {
      if (ready._tag === "Unavailable")
        return [reported(owned, folder, inside)(idle, ready.reason)];
      return evictionOf(owned, folder, inside, idle) ?? [];
    });
  });

// What verify adds: the evictor can run here, unless iCloud's brctl stands in.
export const evictorRefusal = (action: ActionProposal) =>
  Effect.gen(function* () {
    if (action.owner.key === ICLOUD.key) return null;
    const ready = yield* (yield* CloudEvictor).readiness;
    return ready._tag === "Ready" ? null : ready.reason;
  });

export const executeEviction = (paths: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const results = yield* (yield* CloudEvictor).evict(paths);
    const summary = summaryOf(results);
    // Each file was measured before and after (allocated blocks).
    return { freed: measured(summary.freedBytes), note: summary.note } satisfies StepOutcome;
  });
