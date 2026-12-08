// Nothing under an engine's data is removed by hand: only the engines' own commands run. Verify asks
// the engines again: same context or connection, not freeing well beyond what the owner saw.
import { Clock, Effect, Schema } from "effect";
import { EpochSeconds } from "../../../domain/primitives.ts";
import { reported, type StepOutcome } from "../../../domain/step.ts";
import { human } from "../../../text/bytes.ts";
import type { ActionProposal } from "../../action.ts";
import type { Claim, Evidence } from "../../claim.ts";
import {
  type Driver,
  DriverError,
  type DriverEnv,
  type FactsSchema,
  type ManagedData,
  type OwnedView,
  type SurveyContext,
} from "../../driver.ts";
import { decodeFacts, executeEffect, verifyWith } from "../../effects.ts";
import { Host } from "../../host.ts";
import type { ActionKind } from "../../ids.ts";
import { RuleFacts, TrashContents } from "../../ruleActions.ts";
import { claimOf, under } from "../shared/claims.ts";
import { grewMaterially, stillAsPlanned } from "../shared/recheck.ts";
import { literalRuleClaims } from "../shared/ruleClaims.ts";
import { DeeperByHand, DeleteFacts, DeleteInstance, HandFacts } from "./deeper.ts";
import { WITHHELD, WithheldFacts } from "../../withheld.ts";
import { availability, detect, usage } from "./engines.ts";
import { dockerGraph } from "./graph.ts";
import { ITEM_KINDS, ItemFacts, itemChanged, removeItem } from "./items.ts";
import { CLI, ID, type Instance } from "./instances.ts";
import { DfLabels, reclaimedFrom, totalOf } from "./output.ts";
import {
  BytesFacts,
  DOCKER_DAYS,
  EngineNotice,
  PODMAN_KINDS,
  PodmanPruneFacts,
  PRUNE_KINDS,
  PruneFacts,
  propose,
  VmDisk,
  Volumes,
} from "./proposals.ts";
import { identityOf } from "../manifest.ts";

const LISTED_BY: Readonly<Record<string, string>> = {
  colima: "colima list --json",
  lima: "limactl list --json",
  podman: "podman machine list --format json",
};

const evidenceOf = (instance: Instance): Evidence => {
  const command =
    LISTED_BY[instance.kind] ?? (instance.context === null ? null : "docker context ls");
  return command === null
    ? { _tag: "Name", name: instance.owner.label, source: instance.paths[0] ?? "" }
    : { _tag: "ToolReported", command, said: instance.context ?? instance.name };
};

const discover = (context: SurveyContext) =>
  Effect.gen(function* () {
    const { instances, roots } = yield* detect(context.home);
    const owned = instances.flatMap((instance) =>
      instance.paths.map((path) =>
        claimOf({
          path,
          owner: instance.owner,
          evidence: evidenceOf(instance),
          facet: instance.state,
        }),
      ),
    );
    const shared = roots.map((root) =>
      claimOf({
        path: root.path,
        owner: root.owner,
        evidence: { _tag: "Name", name: root.owner.label, source: root.path },
        facet: "Shared",
      }),
    );
    const config = under(context.home, ".docker");
    const cli: ReadonlyArray<Claim> = (yield* (yield* Host).exists(config))
      ? [
          claimOf({
            path: config,
            owner: CLI,
            evidence: { _tag: "Name", name: "docker", source: config },
            facet: "Config",
          }),
        ]
      : [];
    return [...owned, ...shared, ...cli, ...(yield* literalRuleClaims(context, ID))];
  });

const nowSeconds = Effect.map(Clock.currentTimeMillis, (millis) =>
  EpochSeconds.make(Math.floor(millis / 1000)),
);

// The instance of this owner as the engines list it now.
const instanceNow = (key: string) =>
  Effect.gen(function* () {
    const { instances } = yield* detect((yield* Host).home);
    return instances.find((one) => one.owner.key === key) ?? null;
  });

const decoded = <A, I>(schema: Schema.Codec<A, I>, action: ActionProposal) =>
  decodeFacts(ID, action, schema).pipe(Effect.orElseSucceed(() => null));

const pruneChanged = (action: ActionProposal) =>
  Effect.gen(function* () {
    const facts = yield* decoded(PruneFacts, action);
    if (facts === null) return "its facts do not decode";
    const instance = yield* instanceNow(action.owner.key);
    if (instance?.state !== "Running") return "the container engine is not running now";
    if (instance.context !== facts.context)
      return "the container engine changed since it was planned";
    const found = yield* usage(
      facts.context,
      yield* nowSeconds,
      facts.olderThanDays ?? DOCKER_DAYS,
    );
    if (found === null) return "Docker did not say what it holds";
    const now = found.prunes.find((estimate) => estimate.what === facts.what)?.bytes ?? 0;
    return grewMaterially(facts.bytes, now)
      ? `it would now free ${human(now)}, more than the ${human(facts.bytes)} planned`
      : null;
  });

const podmanChanged = (action: ActionProposal) =>
  Effect.gen(function* () {
    const facts = yield* decoded(PodmanPruneFacts, action);
    const instance = yield* instanceNow(action.owner.key);
    if (instance?.state !== "Running") return "the Podman machine is not running now";
    return instance.connection === facts?.connection
      ? null
      : "its connection changed since it was planned";
  });

const deleteChanged = (action: ActionProposal) =>
  Effect.gen(function* () {
    const instance = yield* instanceNow(action.owner.key);
    if (instance === null) return "it is already gone";
    if (instance.state !== "Stopped") return `it is not stopped (${instance.state})`;
    const same =
      action.effect._tag === "ToolCommand" &&
      instance.remove !== null &&
      action.effect.argv.join("\u0000") === instance.remove.join("\u0000");
    return same ? null : "it changed since it was planned";
  });

const isDockerPrune = (kind: ActionKind) => Object.values(PRUNE_KINDS).includes(kind);
const isPodmanPrune = (kind: ActionKind) => Object.values(PODMAN_KINDS).includes(kind);

const isItem = (kind: ActionKind) => ITEM_KINDS.includes(kind);

const recheck = (action: ActionProposal): Effect.Effect<string | null, never, DriverEnv> => {
  if (isDockerPrune(action.kind)) return pruneChanged(action);
  if (isItem(action.kind)) return itemChanged(action, instanceNow);
  if (isPodmanPrune(action.kind)) return podmanChanged(action);
  if (action.kind === DeleteInstance) return deleteChanged(action);
  return stillAsPlanned(action);
};

// What Docker says it reclaimed.
const prune = (action: ActionProposal) =>
  Effect.gen(function* () {
    if (action.effect._tag !== "ToolCommand") {
      return yield* new DriverError({ driver: ID, message: "a prune runs Docker's command" });
    }
    const said = yield* (yield* Host)
      .run(action.effect.argv)
      .pipe(Effect.mapError((error) => new DriverError({ driver: ID, message: error.message })));
    // Its VM disk does not shrink: only Docker can tell what it reclaimed.
    const reclaimed = reclaimedFrom(said);
    return {
      freed: reclaimed === null ? null : reported(reclaimed),
      note: null,
    } satisfies StepOutcome;
  });

// A running docker-compatible instance's data, as Docker breaks it down, and
// what its disk holds beyond that.
const measure = (owned: OwnedView) =>
  Effect.gen(function* () {
    const instance = yield* instanceNow(owned.owner.key);
    const path = instance?.paths[0];
    if (instance?.state !== "Running" || instance.context === null || path === undefined) return [];
    const found = yield* usage(instance.context, yield* nowSeconds, DOCKER_DAYS);
    if (found === null) return [];
    const parts = found.rows.map((row) => ({ label: DfLabels[row.Type], bytes: row.Size }));
    const beyond = owned.total.bytes - totalOf(found.rows);
    const vm = beyond > 0 ? [{ label: "Disk image beyond Docker's data", bytes: beyond }] : [];
    return [{ path, parts: [...parts, ...vm] }];
  });

// The engines' apps keep their VM data in their own Library folders; docker
// (and each engine's own tool) manages it.
const managedData: ReadonlyArray<ManagedData> = [
  {
    driver: ID,
    by: "Docker",
    ids: ["com.docker.docker", "group.com.docker"],
    paths: [
      "~/Library/Containers/com.docker.docker",
      "~/Library/Group Containers/group.com.docker",
    ],
  },
  {
    driver: ID,
    by: "OrbStack",
    ids: ["dev.kdrag0n.MacVirt", "dev.orbstack"],
    paths: ["~/Library/Group Containers/*.dev.orbstack"],
  },
  {
    driver: ID,
    by: "Rancher Desktop",
    ids: ["io.rancherdesktop.app", "rancher-desktop"],
    paths: ["~/Library/Application Support/rancher-desktop", "~/Library/Caches/rancher-desktop"],
  },
];

export const dockerDriver: Driver = {
  ...identityOf("docker"),
  platforms: ["darwin", "linux"],
  actions: new Map<ActionKind, FactsSchema>([
    ...Object.values(PRUNE_KINDS).map((kind): [ActionKind, FactsSchema] => [kind, PruneFacts]),
    ...Object.values(PODMAN_KINDS).map((kind): [ActionKind, FactsSchema] => [
      kind,
      PodmanPruneFacts,
    ]),
    [Volumes, BytesFacts],
    [VmDisk, BytesFacts],
    [EngineNotice, BytesFacts],
    [DeleteInstance, DeleteFacts],
    [DeeperByHand, HandFacts],
    [WITHHELD.docker, WithheldFacts],
    ...ITEM_KINDS.map((kind): [ActionKind, FactsSchema] => [kind, ItemFacts]),
    // Its rules (rules/docker.ts) only trash contents; none reports.
    [TrashContents, RuleFacts],
  ]),
  managedData,
  availability,
  discover,
  measure,
  propose,
  graph: dockerGraph,
  verify: (action, context) => verifyWith(action, context, recheck(action)),
  execute: (action) => {
    if (isDockerPrune(action.kind)) return prune(action);
    return isItem(action.kind) ? removeItem(action) : executeEffect(ID, action);
  },
};
