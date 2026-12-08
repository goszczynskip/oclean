// JetBrains IDEs start a new cache folder per version and leave the old (they rebuild caches;
// settings live elsewhere). minikube downloads its preloads again on `minikube start`; terraform
// init its plugins. From the research (§4); none of them is in Mole.
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { toolIdle } from "../../guard.ts";
import { Host } from "../../host.ts";
import { ActionKind, DriverId, OwnerKey } from "../../ids.ts";
import { freesOf, type Held, nonEmpty, trashProposal } from "../shared/proposals.ts";
import { oldVersions, type Versioned } from "../shared/versions.ts";

export const TrashToolCache = ActionKind.make("TrashToolCache");
export const ToolCacheFacts = Schema.Struct({ tool: Schema.String, plannedAt: EpochSeconds });

const ID = DriverId.make("devToolData");
const owner = (key: string, label: string): OwnerRef => ({
  driver: ID,
  key: OwnerKey.make(key),
  label,
});

const JETBRAINS = owner("jetbrains", "JetBrains IDEs");
const MINIKUBE = owner("minikube", "minikube");
const TERRAFORM = owner("terraform", "Terraform");

export const toolKeys: ReadonlySet<string> = new Set([JETBRAINS.key, MINIKUBE.key, TERRAFORM.key]);

const claim = (path: AbsolutePath, who: OwnerRef, facet: string): Claim => ({
  path,
  owner: who,
  strength: "Exact",
  evidence: [{ _tag: "Name", name: who.label, source: "the tool's layout" }],
  facet,
  boundary: null,
});

// "IntelliJIdea2024.3" → IntelliJIdea, 2024.3; null for anything else.
const jetbrainsVersion = (path: AbsolutePath): Versioned | null => {
  const match = /^([A-Za-z]+)(\d{4}\.\d+)$/.exec(path.split("/").at(-1) ?? "");
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return { group: match[1], version: match[2], path };
};

const jetbrainsClaims = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const root = AbsolutePath.make(join(home, "Library/Caches/JetBrains"));
    const names = yield* (yield* Host).list(root);
    const versions = names.flatMap(
      (name) => jetbrainsVersion(AbsolutePath.make(join(root, name))) ?? [],
    );
    const old = new Set(oldVersions(versions, 1).map((one) => one.path));
    return versions.map((one) => claim(one.path, JETBRAINS, old.has(one.path) ? "old" : "newest"));
  });

const folderClaim = (path: AbsolutePath, who: OwnerRef) =>
  Effect.map(
    Effect.flatMap(Host, (host) => host.exists(path)),
    (there) => (there ? [claim(path, who, "Cache")] : []),
  );

export const toolClaims = (context: SurveyContext) =>
  Effect.gen(function* () {
    const minikube = AbsolutePath.make(join(context.home, ".minikube/cache"));
    const terraform = AbsolutePath.make(join(context.home, ".terraform.d/plugin-cache"));
    return [
      ...(yield* jetbrainsClaims(context.home)),
      ...(yield* folderClaim(minikube, MINIKUBE)),
      ...(yield* folderClaim(terraform, TERRAFORM)),
    ];
  });

const WHY: Readonly<Record<string, string>> = {
  jetbrains: "caches of an IDE version a newer one replaced; rebuilt if that version starts again.",
  minikube: "preloaded Kubernetes images and its base image; downloaded again by `minikube start`.",
  terraform: "the shared provider cache; `terraform init` downloads providers again.",
};

export const proposeTool = (one: Held, now: EpochSeconds) =>
  Effect.gen(function* () {
    const key = one.claim.owner.key;
    if (key === JETBRAINS.key && one.claim.facet !== "old") return null;
    const whole = key === JETBRAINS.key;
    const names = whole ? [] : yield* (yield* Host).list(one.claim.path);
    const paths = nonEmpty(
      whole ? [one.claim.path] : names.map((name) => AbsolutePath.make(join(one.claim.path, name))),
    );
    if (paths === null) return null;
    const facts: typeof ToolCacheFacts.Encoded = { tool: key, plannedAt: now };
    return trashProposal(paths, {
      owner: one.claim.owner,
      kind: TrashToolCache,
      frees: freesOf([one.own]),
      risk: "Low",
      regenerates: whole ? "Rebuilt" : "Redownloaded",
      guards: [
        whole ? { _tag: "NoOpenHandles", paths } : toolIdle(key),
        { _tag: "NotModifiedSince", paths, since: now },
      ],
      facts,
      why: `${one.claim.owner.label}: ${WHY[key] ?? ""}`,
    });
  });
