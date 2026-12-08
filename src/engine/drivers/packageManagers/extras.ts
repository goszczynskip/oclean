// `dart pub cache clean` also removes globally activated packages (Medium). CocoaPods' `master`
// specs repo is legacy (trunk is a CDN now). uv: `uv cache clean` beside `uv cache prune`
// (decision 2: both offered).
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { toolIdle } from "../../guard.ts";
import { Host } from "../../host.ts";
import { ActionKind, DriverId, OwnerKey } from "../../ids.ts";
import { freesOf, type Held, notice, toolProposal, trashProposal } from "../shared/proposals.ts";

export const CleanToolCache = ActionKind.make("CleanToolCache");
export const EmptyWithTool = ActionKind.make("EmptyWithTool");
export const ToolCacheFacts = Schema.Struct({ tool: Schema.String, plannedAt: EpochSeconds });

const ID = DriverId.make("packageManagers");
const owner = (key: string, label: string): OwnerRef => ({
  driver: ID,
  key: OwnerKey.make(key),
  label,
});

interface Extra {
  readonly owner: OwnerRef;
  readonly at: (home: string, env: (name: string) => string | undefined) => string;
  readonly facet: string;
}

const EXTRA_SOURCE = "the tool's layout";
const PUB = owner("pub", "Dart pub cache");
const PODS = owner("cocoapods", "CocoaPods");
const CARGO = owner("cargo", "Cargo registry cache");

const extras: ReadonlyArray<Extra> = [
  { owner: PUB, facet: "Cache", at: (home, env) => env("PUB_CACHE") ?? join(home, ".pub-cache") },
  { owner: PODS, facet: "Cache", at: (home) => join(home, "Library/Caches/CocoaPods") },
  { owner: PODS, facet: "Specs", at: (home) => join(home, ".cocoapods/repos/master") },
  {
    owner: CARGO,
    facet: "Sources",
    at: (home, env) => join(env("CARGO_HOME") ?? join(home, ".cargo"), "registry/src"),
  },
];

export const extraClaims = (context: SurveyContext) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const found = yield* Effect.forEach(extras, (extra) => {
      const path = AbsolutePath.make(extra.at(context.home, host.env));
      return host.exists(path).pipe(
        Effect.map((there): ReadonlyArray<Claim> =>
          there
            ? [
                {
                  path,
                  owner: extra.owner,
                  strength: "Exact",
                  evidence: [{ _tag: "Name", name: extra.owner.label, source: EXTRA_SOURCE }],
                  facet: extra.facet,
                  boundary: null,
                },
              ]
            : [],
        ),
      );
    });
    return found.flat();
  });

const facts = (tool: string, now: EpochSeconds): typeof ToolCacheFacts.Encoded => ({
  tool,
  plannedAt: now,
});

const pubCache = (one: Held, now: EpochSeconds) =>
  Effect.gen(function* () {
    if (!(yield* (yield* Host).onPath("dart"))) {
      return notice({
        owner: PUB,
        target: one.claim.path,
        hint: "`dart pub cache clean` empties it; install Dart or Flutter to run it.",
      });
    }
    return toolProposal([one.claim.path], ["dart", "pub", "cache", "clean", "--force"], {
      owner: PUB,
      kind: CleanToolCache,
      frees: freesOf([one.own]),
      risk: "Medium",
      regenerates: "Redownloaded",
      guards: [toolIdle("dart", "flutter")],
      facts: facts("dart", now),
      why: "Dart pub cache: packages download again on the next `pub get`; globally activated tools must be activated again.",
    });
  });

const podsCache = (one: Held, now: EpochSeconds) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const common = {
      owner: PODS,
      kind: CleanToolCache,
      frees: freesOf([one.own]),
      risk: "Low" as const,
      regenerates: "Redownloaded" as const,
      guards: [toolIdle("pod")],
      facts: facts("pod", now),
      why: "CocoaPods: downloaded pods; `pod install` downloads them again.",
    };
    if (yield* host.onPath("pod")) {
      if (one.claim.facet === "Specs") {
        return toolProposal([one.claim.path], ["pod", "repo", "remove", "master"], {
          ...common,
          why: "CocoaPods' legacy master specs repo: pods resolve through the trunk CDN now.",
        });
      }
      return toolProposal([one.claim.path], ["pod", "cache", "clean", "--all"], common);
    }
    if (one.claim.facet === "Specs") return null;
    const names = yield* host.list(one.claim.path);
    const paths = names.map((name) => AbsolutePath.make(join(one.claim.path, name)));
    const [first, ...rest] = paths;
    return first === undefined ? null : trashProposal([first, ...rest], common);
  });

const cargoSources = (one: Held, now: EpochSeconds) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(one.claim.path);
    const [first, ...rest] = names.map((name) => AbsolutePath.make(join(one.claim.path, name)));
    if (first === undefined) return null;
    return trashProposal([first, ...rest], {
      owner: CARGO,
      kind: CleanToolCache,
      frees: freesOf([one.own]),
      risk: "Low",
      regenerates: "Rebuilt",
      guards: [toolIdle("cargo", "rustc", "rustdoc", "clippy-driver", "cargo-nextest")],
      facts: facts("cargo", now),
      why: "Cargo: crates unpacked from the registry cache; cargo unpacks them again when it builds.",
    });
  });

// A claim of this module: not by a rule, by the tool's own layout.
export const isExtra = (claim: Claim) =>
  claim.evidence[0]._tag === "Name" && claim.evidence[0].source === EXTRA_SOURCE;

export const proposeExtra = (
  one: Held,
  now: EpochSeconds,
): Effect.Effect<ActionProposal | null, never, Host> => {
  if (one.claim.owner.key === PUB.key) return pubCache(one, now);
  if (one.claim.owner.key === PODS.key) return podsCache(one, now);
  if (one.claim.facet === "Sources") return cargoSources(one, now);
  return Effect.succeed(null);
};

// uv's whole cache, beside the rule's prune: everything goes, downloaded again.
export const uvClean = (one: Held, now: EpochSeconds) =>
  toolProposal([one.claim.path], ["uv", "cache", "clean"], {
    owner: one.claim.owner,
    kind: EmptyWithTool,
    frees: freesOf([one.own]),
    risk: "Medium",
    regenerates: "Redownloaded",
    guards: [toolIdle("uv", "uvx")],
    facts: facts("uv", now),
    why: "uv cache: empties it whole (prune keeps what environments use); every environment downloads its packages again.",
  });
