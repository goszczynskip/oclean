// The version pnpm uses is pruned by pnpm (only it knows what no project uses); without pnpm's
// answer nobody knows which version is in use, and nothing is proposed.
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { AbsolutePath, type EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim, Evidence } from "../../claim.ts";
import type { OwnedView, SurveyContext } from "../../driver.ts";
import { toolIdle } from "../../guard.ts";
import { Host } from "../../host.ts";
import { ActionKind } from "../../ids.ts";
import type { PathRule } from "../../rule.ts";
import { freesOf, type Held, trashProposal } from "../shared/proposals.ts";
import { ruleClaim } from "../shared/ruleClaims.ts";
import { isStoreVersion, pnpmRoots, pnpmStore } from "./locate.ts";

export const TrashOldStore = ActionKind.make("TrashOldStore");
export const OldStoreFacts = Schema.Struct({
  version: Schema.String,
  current: Schema.NullOr(AbsolutePath),
});

// What pnpm says about its store now; null when it does not answer.
const askPnpm = Effect.gen(function* () {
  const said = yield* (yield* Host).run(["pnpm", "store", "path"]).pipe(Effect.option);
  return Option.isSome(said) ? pnpmStore(said.value) : null;
});

const facetOf = (path: AbsolutePath, current: AbsolutePath | null) => {
  if (current === null) return "unknown";
  return path === current ? "current" : "old";
};

const rootClaims = (root: AbsolutePath, rule: PathRule, current: AbsolutePath | null) =>
  Effect.gen(function* () {
    const versions = (yield* (yield* Host).list(root)).filter((name) => isStoreVersion(name));
    return versions.flatMap((version) => {
      const path = AbsolutePath.make(join(root, version));
      const reported: Evidence | undefined =
        current === null
          ? undefined
          : { _tag: "ToolReported", command: "pnpm store path", said: current };
      const claim = ruleClaim(path, rule, reported);
      return claim === null ? [] : [{ ...claim, facet: facetOf(path, current) } satisfies Claim];
    });
  });

export const pnpmClaims = (context: SurveyContext, rule: PathRule) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const store = yield* askPnpm;
    const roots = pnpmRoots(context.home, store?.root ?? null, host.env("XDG_DATA_HOME"));
    const found = yield* Effect.forEach(roots, (root) =>
      rootClaims(root, rule, store?.current ?? null),
    );
    return found.flat();
  });

export const oldStore = (owned: OwnedView, one: Held, now: EpochSeconds): ActionProposal => {
  const current = owned.claims.find(({ claim }) => claim.facet === "current")?.claim.path;
  const version = one.claim.path.split("/").at(-1) ?? "";
  const facts: typeof OldStoreFacts.Encoded = { version, current: current ?? null };
  return trashProposal([one.claim.path], {
    owner: owned.owner,
    kind: TrashOldStore,
    frees: freesOf([one.own]),
    risk: "Low",
    regenerates: "Redownloaded",
    guards: [toolIdle("pnpm"), { _tag: "NotModifiedSince", paths: [one.claim.path], since: now }],
    facts,
    why: `pnpm store ${version}: pnpm now uses another store version; this one is no longer read.`,
  });
};

// pnpm still names the store version the action was planned against.
export const recheckPnpm = (action: ActionProposal) =>
  Effect.gen(function* () {
    const store = yield* askPnpm;
    if (store === null) return "pnpm did not say where its store is";
    if (action.kind === TrashOldStore && store.current === action.targets[0]) {
      return "pnpm uses this store version again";
    }
    return null;
  });
