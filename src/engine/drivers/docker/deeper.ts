// Docker Desktop, OrbStack and Rancher Desktop have no command to delete their VM: reported with
// what to do by hand. A running VM is not deleted: it has to be stopped first. Either way its
// Delete VM is withheld, with why (engine/withheld.ts).
import { Schema } from "effect";
import { Bytes, EpochSeconds } from "../../../domain/primitives.ts";
import { human } from "../../../text/bytes.ts";
import type { ActionProposal } from "../../action.ts";
import type { OwnedView } from "../../driver.ts";
import { ActionKind } from "../../ids.ts";
import {
  deeperThan,
  freesOf,
  type ModeFacts,
  notProtected,
  onlyChoice,
  proposalOf,
  reportOf,
} from "../shared/proposals.ts";
import type { EngineKind, Instance } from "./instances.ts";
import { keptReason, VM_RUNNING, VM_UNKNOWN, WITHHELD, withheld } from "../../withheld.ts";

export const DeleteInstance = ActionKind.make("DeleteInstance");
export const DeeperByHand = ActionKind.make("DeeperByHand");

export const DeleteFacts = Schema.Struct({
  engine: Schema.String,
  name: Schema.String,
  diskBytes: Bytes,
  lastStart: Schema.NullOr(EpochSeconds),
});
export const HandFacts = Schema.Struct({ engine: Schema.String });

const BY_HAND: Partial<Record<EngineKind, string>> = {
  dockerDesktop:
    "Docker Desktop has no command to delete or shrink its disk image: Troubleshoot → Clean / Purge data empties it, and every container, image and volume is lost.",
  orbstack:
    "OrbStack has no documented command to delete its engine's data (its disk gives space back by itself): resetting it in its settings loses every container, image and volume.",
  rancherDesktop:
    "Rancher Desktop: Troubleshooting → Factory Reset (rdctl factory-reset) deletes its VM, and every container, image and volume is lost.",
};

const modeAfter = (first: ActionProposal | null): ModeFacts =>
  first === null ? onlyChoice : deeperThan(first);

const lastStarted = (instance: Instance) =>
  instance.lastStart === null
    ? ""
    : `, last started ${new Date(instance.lastStart * 1000).toISOString().slice(0, 10)}`;

const deletion = (
  owned: OwnedView,
  instance: Instance,
  first: ActionProposal | null,
  now: EpochSeconds,
) => {
  const [target, ...rest] = instance.paths;
  if (target === undefined || instance.remove === null) return [];
  return [
    proposalOf({
      owner: instance.owner,
      kind: DeleteInstance,
      target,
      alsoTargets: rest,
      effect: { _tag: "ToolCommand", argv: instance.remove, cwd: null },
      frees: freesOf([owned.total]),
      facts: {
        engine: instance.kind,
        name: instance.name,
        diskBytes: owned.total.bytes,
        lastStart: instance.lastStart,
      },
      mode: modeAfter(first),
      guards: [
        ...instance.paths.map((path) => notProtected(path)),
        { _tag: "ToolAvailable", tool: instance.remove[0] },
        { _tag: "NotModifiedSince", paths: [target, ...rest], since: now },
      ],
      risk: "High",
      regenerates: "Lost",
      why: `Delete ${instance.owner.label} (${human(owned.total.bytes)} on disk${lastStarted(instance)}): every container, image and volume inside it is lost.`,
    }),
  ];
};

// Why its VM is not deleted: docker.keep names it, or it runs (or may); null when it may be.
const deletionWithheld = (instance: Instance, kept: boolean) => {
  if (kept) return keptReason("docker", "Config");
  if (instance.state === "Stopped") return null;
  return instance.state === "Unknown" ? VM_UNKNOWN : VM_RUNNING;
};

export const deeperProposals = (
  owned: OwnedView,
  instance: Instance,
  first: ActionProposal | null,
  context: { readonly now: EpochSeconds; readonly kept: boolean },
): ReadonlyArray<ActionProposal> => {
  const target = instance.paths[0];
  if (instance.remove !== null) {
    const reason = deletionWithheld(instance, context.kept);
    if (reason === null) return deletion(owned, instance, first, context.now);
    return target === undefined
      ? []
      : [withheld({ owner: instance.owner, kind: WITHHELD.docker, target, reason })];
  }
  const why = BY_HAND[instance.kind];
  if (why === undefined || target === undefined) return [];
  return [
    reportOf({
      owner: instance.owner,
      kind: DeeperByHand,
      target,
      facts: { engine: instance.kind },
      mode: modeAfter(first),
      why,
    }),
  ];
};
