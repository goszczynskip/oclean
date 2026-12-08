// Ollama's blobs are shared between models and cannot be split safely, so the models folder goes
// whole; the rest of ~/.ollama is a second choice, since it is not downloaded again.
import { Effect } from "effect";
import { type AbsolutePath, BundleId, type EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { OwnerRef } from "../../claim.ts";
import type { OwnedView } from "../../driver.ts";
import type { Guard } from "../../guard.ts";
import { Host } from "../../host.ts";
import { ActionKind } from "../../ids.ts";
import { protectionReason, type Sheltered } from "../../protection.ts";
import { under } from "../shared/claims.ts";
import {
  freesOf,
  type Held,
  nonEmpty,
  notProtected,
  trashOf,
  trashProposal,
} from "../shared/proposals.ts";
import { manifestsIn, modelName } from "./ollama.ts";

export const TrashLeftoverModels = ActionKind.make("TrashLeftoverModels");
export const TrashLeftoverData = ActionKind.make("TrashLeftoverData");

const OLLAMA_APP_IDS = [BundleId.make("com.electron.ollama"), BundleId.make("com.ollama.ollama")];

// Ollama.app in either Applications folder.
export const ollamaApp = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const places = [under("/Applications", "Ollama.app"), under(home, "Applications/Ollama.app")];
    const found = yield* Effect.filter(places, (path) => host.exists(path));
    return found.length > 0;
  });

const absent = (paths: readonly [AbsolutePath, ...Array<AbsolutePath>]): ReadonlyArray<Guard> => [
  {
    _tag: "ProcessNotRunning",
    bundleIds: OLLAMA_APP_IDS,
    names: ["ollama", "Ollama"],
    bundlePaths: [],
  },
  { _tag: "OwnerAbsent", bundleIds: OLLAMA_APP_IDS, teamIds: [], groups: [] },
  { _tag: "NoOpenHandles", paths },
];

const modelsLeftover = (owner: OwnerRef, one: Held) =>
  Effect.gen(function* () {
    const manifests = yield* manifestsIn(one.claim.path);
    const models = manifests.map((manifest) => modelName(manifest.segments));
    return trashOf(one, {
      owner,
      kind: TrashLeftoverModels,
      facts: { models },
      guards: [notProtected(one.claim.path), ...absent([one.claim.path])],
      risk: "Medium",
      regenerates: "Redownloaded",
      mode: { mode: "Default", preselect: false },
      why: `Ollama is not installed; these models are left behind${models.length === 0 ? "" : `: ${models.join(", ")}`}. Without Ollama they are not downloaded again.`,
    });
  });

// What else ~/.ollama holds besides the models (claimed on their own), and
// nothing protected.
const dataLeftover = (owner: OwnerRef, data: Held, sheltered: Sheltered, now: EpochSeconds) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(data.claim.path);
    const rest = nonEmpty(
      names
        .map((name) => under(data.claim.path, name))
        .filter((path) => path !== under(data.claim.path, "models"))
        .filter((path) => protectionReason(path, sheltered) === null),
    );
    if (rest === null) return null;
    return trashProposal(rest, {
      owner,
      kind: TrashLeftoverData,
      frees: freesOf([data.own]),
      facts: { plannedAt: now },
      guards: [...absent(rest), { _tag: "NotModifiedSince", paths: rest, since: now }],
      risk: "Medium",
      regenerates: "Lost",
      why: "Ollama is not installed; its key, history and logs are left behind in ~/.ollama (not downloaded again).",
    });
  });

// The leftovers of an owner whose Ollama is gone.
export const leftovers = (owned: OwnedView, sheltered: Sheltered, now: EpochSeconds) =>
  Effect.gen(function* () {
    const models = owned.claims.find((one) => one.claim.facet === "Models");
    const data = owned.claims.find((one) => one.claim.facet === "Data");
    const found: Array<ActionProposal> = [];
    if (models !== undefined) found.push(yield* modelsLeftover(owned.owner, models));
    if (data !== undefined) {
      const rest = yield* dataLeftover(owned.owner, data, sheltered, now);
      if (rest !== null) found.push({ ...rest, preselect: false });
    }
    return found;
  });
