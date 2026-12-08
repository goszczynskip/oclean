import { Effect, Schema } from "effect";
import { isStrictlyUnder } from "../../../domain/paths.ts";
import { type AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { DriverEnv, OwnedView, SurveyContext } from "../../driver.ts";
import { type Guard, xcodeIdle } from "../../guard.ts";
import { ActionKind } from "../../ids.ts";
import { guardsFor, rulesOf } from "../../rule.ts";
import { under } from "../shared/claims.ts";
import { notProtected, reportOf, trashOf } from "../shared/proposals.ts";
import { ruleProposal } from "../shared/ruleClaims.ts";
import {
  DERIVED_DATA_RULE,
  DEVICE_SUPPORT_RULE,
  derivedDataOf,
  developerOf,
  ID,
  OWNERS,
  supportRootOf,
} from "./claims.ts";
import { listPairedBuilds, PLATFORMS, supportVerdicts } from "./deviceSupport.ts";
import { simulatorProposals } from "./simulatorActions.ts";
import { listToolchains, toolchainsInUse, toolchainUse } from "./toolchains.ts";

export const TrashDerivedData = ActionKind.make("TrashDerivedData");
export const TrashDeviceSupport = ActionKind.make("TrashDeviceSupport");
export const TrashToolchain = ActionKind.make("TrashToolchain");

export const PlannedFacts = Schema.Struct({ plannedAt: EpochSeconds });
export const SupportFacts = Schema.Struct({ build: Schema.String, plannedAt: EpochSeconds });
export const ToolchainFacts = Schema.Struct({ names: Schema.Array(Schema.String) });

const unchangedSince = (path: AbsolutePath, now: EpochSeconds): Guard => ({
  _tag: "NotModifiedSince",
  paths: [path],
  since: now,
});

const nameOf = (path: AbsolutePath) => path.split("/").at(-1) ?? path;

export const DeviceFSNote = ActionKind.make("DeviceFSNote");
export const NoteFacts = Schema.Struct({});

// Why the Developer folder's DeviceFS is never counted: one line, shown.
const deviceFSNote = (owned: OwnedView, context: SurveyContext) => {
  const developer = developerOf(context.home);
  const mounted = owned.map.claims.get(under(developer, "CoreDevice/DeviceFS"));
  if (mounted?.boundary !== "Exclude") return [];
  return [
    reportOf({
      owner: owned.owner,
      kind: DeviceFSNote,
      target: developer,
      facts: {},
      why: "CoreDevice/DeviceFS is a connected device's own filesystem, mounted by macOS: it holds no bytes on this disk and is never counted or cleaned.",
    }),
  ];
};

const ruleGuards = (context: SurveyContext, id: string, path: AbsolutePath) => {
  const rule = rulesOf(context.rules, ID).find((one) => one.id === id);
  return rule === undefined ? [notProtected(path), xcodeIdle] : guardsFor(rule, path, context.now);
};

const derivedDataProposals = (owned: OwnedView, context: SurveyContext) =>
  owned.claims
    .filter((one) => one.claim.path !== derivedDataOf(context.home) && one.claim.facet === "Item")
    .map((one) =>
      trashOf(one, {
        owner: owned.owner,
        kind: TrashDerivedData,
        facts: { plannedAt: context.now },
        guards: [
          ...ruleGuards(context, DERIVED_DATA_RULE, one.claim.path),
          unchangedSince(one.claim.path, context.now),
        ],
        why: `DerivedData of ${nameOf(one.claim.path)}: build products Xcode builds again.`,
      }),
    );

const supportProposals = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const paired = yield* listPairedBuilds;
    return PLATFORMS.flatMap((platform) => {
      const root = supportRootOf(context.home, platform);
      const items = owned.claims.filter((one) => isStrictlyUnder(one.claim.path, root));
      const verdicts = supportVerdicts(
        items.map((one) => nameOf(one.claim.path)),
        paired,
      );
      return items.flatMap((one) => {
        const verdict = verdicts.get(nameOf(one.claim.path));
        if (verdict?._tag !== "Trash") return [];
        return [
          trashOf(one, {
            owner: owned.owner,
            kind: TrashDeviceSupport,
            facts: { build: verdict.build, plannedAt: context.now },
            guards: [
              ...ruleGuards(context, DEVICE_SUPPORT_RULE, one.claim.path),
              unchangedSince(one.claim.path, context.now),
            ],
            regenerates: "Redownloaded",
            why: `${platform} device support ${nameOf(one.claim.path)}: no paired device runs it; Xcode copies it again when one connects.`,
          }),
        ];
      });
    });
  });

const toolchainProposals = (owned: OwnedView) =>
  Effect.gen(function* () {
    const use = yield* toolchainUse;
    const root = owned.claims.find((one) => one.claim.facet === "Folder")?.claim.path;
    if (use === null || root === undefined) return [];
    const found = yield* listToolchains(root);
    const busy = toolchainsInUse(found, use);
    return found.flatMap((toolchain) => {
      const one = owned.claims.find((held) => held.claim.path === toolchain.path);
      // A symlink to another toolchain frees nothing; the one in use stays.
      if (one === undefined || toolchain.real !== toolchain.path || busy.has(toolchain.path)) {
        return [];
      }
      return [
        trashOf(one, {
          owner: owned.owner,
          kind: TrashToolchain,
          facts: { names: toolchain.names },
          guards: [notProtected(toolchain.path), xcodeIdle],
          regenerates: "Redownloaded",
          why: `Swift toolchain ${nameOf(toolchain.path)}, not in use: install it again from swift.org when needed.`,
        }),
      ];
    });
  });

const ruleProposals = (owned: OwnedView, context: SurveyContext) =>
  Effect.forEach(owned.claims, (one) => ruleProposal(one, owned, context, ID)).pipe(
    Effect.map((found) => found.filter((proposal) => proposal !== null)),
  );

export const propose = (
  owned: OwnedView,
  context: SurveyContext,
): Effect.Effect<ReadonlyArray<ActionProposal>, never, DriverEnv> => {
  switch (owned.owner.key) {
    case OWNERS.simulators.key:
      return simulatorProposals(owned, context);
    case OWNERS.derivedData.key:
      return Effect.succeed(derivedDataProposals(owned, context));
    case OWNERS.deviceSupport.key:
      return supportProposals(owned, context);
    case OWNERS.toolchains.key:
      return toolchainProposals(owned);
    case OWNERS.developer.key:
      return Effect.succeed(deviceFSNote(owned, context));
    case OWNERS.deviceFS.key:
      return Effect.succeed([]);
    default:
      return ruleProposals(owned, context);
  }
};
