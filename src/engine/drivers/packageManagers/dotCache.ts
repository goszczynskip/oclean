// By the XDG convention a tool keeps in ~/.cache only what it downloads or rebuilds. The claim is
// Heuristic: any other claim on the folder wins. A folder named like a running process is left
// alone; when ps cannot tell, every folder is only reported.
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { isStrictlyUnder } from "../../../domain/paths.ts";
import { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { Claim } from "../../claim.ts";
import type { OwnedView, SurveyContext } from "../../driver.ts";
import { toolIdle } from "../../guard.ts";
import { Host } from "../../host.ts";
import { ActionKind, DriverId, OwnerKey } from "../../ids.ts";
import { runningAs } from "../shared/probes.ts";
import { freesOf, type Held, notice, trashProposal } from "../shared/proposals.ts";

export const TrashCacheFolder = ActionKind.make("TrashCacheFolder");
export const CacheFolderFacts = Schema.Struct({ name: Schema.String, plannedAt: EpochSeconds });

const ID = DriverId.make("packageManagers");
const PREFIX = "cache:";

// Folders of ~/.cache other drivers own or that hold more than a cache.
const OTHERS = new Set([
  "lm-studio",
  "huggingface",
  "torch",
  "whisper",
  "codex-runtimes",
  "puppeteer",
]);

export const isDotCacheOwner = (owned: OwnedView) => owned.owner.key.startsWith(PREFIX);

// One Heuristic claim per folder of ~/.cache that is not already claimed.
export const dotCacheClaims = (context: SurveyContext, claimed: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const root = AbsolutePath.make(join(context.home, ".cache"));
    const names = yield* (yield* Host).list(root);
    return names.flatMap((name): ReadonlyArray<Claim> => {
      const path = AbsolutePath.make(join(root, name));
      if (name.startsWith(".") || OTHERS.has(name) || claimed.has(path)) return [];
      return [
        {
          path,
          owner: { driver: ID, key: OwnerKey.make(`${PREFIX}${name}`), label: `~/.cache/${name}` },
          strength: "Heuristic",
          evidence: [{ _tag: "Name", name, source: "~/.cache (XDG cache folders)" }],
          facet: "Cache",
          boundary: null,
        },
      ];
    });
  });

const holdsOthers = (owned: OwnedView, path: AbsolutePath) =>
  [...owned.map.claims.keys()].some((other) => isStrictlyUnder(other, path));

// Why a folder stays; null when it may go.
const keepReason = (
  owned: OwnedView,
  name: string,
  path: AbsolutePath,
  running: ReadonlySet<string> | null,
) => {
  if (holdsOthers(owned, path)) return "it holds folders other tools own";
  if (running === null) return "the running processes could not be read";
  const user = runningAs(running, name);
  return user === null ? null : `${user} is running; it may be using it`;
};

export const proposeDotCache = (
  owned: OwnedView,
  one: Held,
  running: ReadonlySet<string> | null,
  now: EpochSeconds,
) => {
  const path = one.claim.path;
  const name = path.split("/").at(-1) ?? "";
  const keep = keepReason(owned, name, path, running);
  if (keep !== null) {
    return notice({ owner: owned.owner, target: path, hint: `Kept: ${keep}.`, open: path });
  }
  const facts: typeof CacheFolderFacts.Encoded = { name, plannedAt: now };
  return trashProposal([path], {
    owner: owned.owner,
    kind: TrashCacheFolder,
    frees: freesOf([one.own]),
    risk: "Low",
    regenerates: "Rebuilt",
    guards: [toolIdle(name), { _tag: "NotModifiedSince", paths: [path], since: now }],
    facts,
    why: `~/.cache/${name}: a tool's cache, downloaded or rebuilt when needed.`,
  });
};
