// Ported from TrashApp's verify.
import { Effect, Schema } from "effect";
import type { ActionProposal } from "../../action.ts";
import { indexInventory } from "./appIndex.ts";
import { ID } from "./claims.ts";
import {
  AppFacts,
  LeftoverFacts,
  Notice,
  NoticeFacts,
  RemoveLeftovers,
  Uninstall,
  UninstallFacts,
} from "./facts.ts";
import { AppInventory, type Inventory } from "./inventory.ts";
import { decodeFacts } from "../../effects.ts";

// The stored facts in the shape of their kind; a failure says why.
export const factsOf = <A, I>(schema: Schema.Codec<A, I>, action: ActionProposal) =>
  decodeFacts(ID, action, schema);

interface Planned {
  readonly path: string;
  readonly bundleId: string;
}

const atPath = (inventory: Inventory, planned: Planned) => {
  const found = inventory.bundles.find((one) => one.path === planned.path);
  if (found === undefined) return { reason: "it is gone", bundle: null } as const;
  if (found.bundleId !== planned.bundleId) {
    return { reason: "another app is at this path", bundle: null } as const;
  }
  return { reason: null, bundle: found } as const;
};

const sharedNow = (inventory: Inventory, planned: UninstallFacts) => {
  const index = indexInventory(inventory);
  const other = planned.groups
    .map((group) => ({
      group,
      app: (index.groups.get(group) ?? []).find((app) => app.bundleId !== planned.bundleId),
    }))
    .find((one) => one.app !== undefined);
  return other?.app === undefined ? null : `${other.group} is shared with ${other.app.name} now`;
};

const uninstallStillWanted = (planned: UninstallFacts) =>
  Effect.gen(function* () {
    const apps = yield* AppInventory;
    const inventory = yield* apps.inventory;
    const there = atPath(inventory, planned);
    if (there.bundle === null) return there.reason;
    const policy = yield* apps.policy;
    if ([...policy.keep, ...policy.held].includes(planned.bundleId)) return "the owner keeps it";
    const details = yield* apps.details(there.bundle);
    if (details.lastUsed !== planned.lastUsed) return "it was opened since it was planned";
    return sharedNow(inventory, planned);
  });

const leftoverStillLeft = Effect.gen(function* () {
  const { complete } = yield* (yield* AppInventory).inventory;
  return complete ? null : "the app list is incomplete now";
});

export const recheck = (action: ActionProposal) =>
  Effect.gen(function* () {
    if (action.kind === Uninstall) {
      return yield* uninstallStillWanted(yield* factsOf(UninstallFacts, action));
    }
    if (action.kind === RemoveLeftovers) {
      yield* factsOf(LeftoverFacts, action);
      return yield* leftoverStillLeft;
    }
    if (action.kind === Notice) {
      yield* factsOf(NoticeFacts, action);
      return "a notice has nothing to run";
    }
    const planned = yield* factsOf(AppFacts, action);
    return atPath(yield* (yield* AppInventory).inventory, planned).reason;
  });
