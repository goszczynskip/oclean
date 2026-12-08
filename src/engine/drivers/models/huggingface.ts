// $HF_HUB_CACHE or ~/.cache/huggingface/hub. Whether the `hf` tool is installed does not matter.
import { Effect } from "effect";
import type { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { OwnerRef } from "../../claim.ts";
import type { OwnedView } from "../../driver.ts";
import { Host } from "../../host.ts";
import { ActionKind } from "../../ids.ts";
import { claimOf, entriesOf, homeOf, under } from "../shared/claims.ts";
import { notProtected, trashOf } from "../shared/proposals.ts";

export const TrashCachedRepo = ActionKind.make("TrashCachedRepo");

const KINDS = ["models--", "datasets--", "spaces--"];

const hubRoot = (home: AbsolutePath) =>
  homeOf("HF_HUB_CACHE", under(home, ".cache/huggingface/hub"));

// models--org--name → "org/name (model)".
const repoName = (path: AbsolutePath) => {
  const name = path.split("/").at(-1) ?? "";
  const [kind = "", ...parts] = name.split("--");
  return `${parts.join("/")} (${kind.replace(/s$/, "")})`;
};

export const hubClaims = (owner: OwnerRef, home: AbsolutePath) =>
  Effect.gen(function* () {
    const root = yield* hubRoot(home);
    if (!(yield* (yield* Host).exists(root))) return [];
    const repos = (yield* entriesOf(root)).filter((path) =>
      KINDS.some((kind) => (path.split("/").at(-1) ?? "").startsWith(kind)),
    );
    const evidence = { _tag: "Name", name: "Hugging Face", source: root } as const;
    return repos.map((path) => claimOf({ path, owner, evidence, facet: "Repository" }));
  });

export const hubProposals = (owned: OwnedView, now: EpochSeconds) =>
  owned.claims
    .filter((one) => one.claim.facet === "Repository")
    // An empty one (a download that never finished) frees nothing.
    .filter((one) => one.own.bytes > 0 || !one.own.complete)
    .map((one) =>
      trashOf(one, {
        owner: owned.owner,
        kind: TrashCachedRepo,
        facts: { plannedAt: now },
        guards: [
          notProtected(one.claim.path),
          {
            _tag: "ProcessNotRunning",
            bundleIds: [],
            names: ["hf", "huggingface-cli"],
            bundlePaths: [],
          },
          { _tag: "NoOpenHandles", paths: [one.claim.path] },
          { _tag: "NotModifiedSince", paths: [one.claim.path], since: now },
        ],
        risk: "Medium",
        regenerates: "Redownloaded",
        mode: { mode: "Default", preselect: false },
        due: false,
        why: `Hugging Face cache: ${repoName(one.claim.path)}; downloaded again the next time a program asks for it.`,
      }),
    );
