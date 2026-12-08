// Podman's prunes: what they free only Podman knows. Docker Desktop's disk image beyond what Docker
// holds is reported: no command shrinks it.
import { Effect, Schema } from "effect";
import { Bytes, DayCount, EpochSeconds } from "../../../domain/primitives.ts";
import { human } from "../../../text/bytes.ts";
import type { ActionProposal } from "../../action.ts";
import type { DriverEnv, OwnedView, SurveyContext } from "../../driver.ts";
import { ActionKind } from "../../ids.ts";
import { defaultMode, proposalOf, reportOf } from "../shared/proposals.ts";
import { ruleProposal } from "../shared/ruleClaims.ts";
import { deeperProposals } from "./deeper.ts";
import { DEFAULT_DOCKER_DAYS } from "./section.ts";
import { detect, usage, type Usage } from "./engines.ts";
import { ID, type Instance } from "./instances.ts";
import {
  podmanPruneArgv,
  Prune,
  type PruneEstimate,
  pruneArgv,
  sizeOf,
  totalOf,
} from "./output.ts";

// Without the owner's config (tests, measuring): the default docker.unused_days.
export const DOCKER_DAYS = DayCount.make(DEFAULT_DOCKER_DAYS);

// The owner's docker.unused_days, from the config in force.
const dockerDaysIn = (context: SurveyContext) =>
  context.config === undefined ? DOCKER_DAYS : DayCount.make(context.config.docker.unusedDays);

export const PRUNE_KINDS: Readonly<Record<Prune, ActionKind>> = {
  DanglingImages: ActionKind.make("PruneDanglingImages"),
  UnusedImages: ActionKind.make("PruneUnusedImages"),
  BuildCache: ActionKind.make("PruneBuildCache"),
};
export const PODMAN_KINDS = {
  DanglingImages: ActionKind.make("PodmanPruneDanglingImages"),
  UnusedImages: ActionKind.make("PodmanPruneUnusedImages"),
} as const;
export const Volumes = ActionKind.make("Volumes");
export const VmDisk = ActionKind.make("VmDisk");
export const EngineNotice = ActionKind.make("EngineNotice");

export const PruneFacts = Schema.Struct({
  what: Prune,
  olderThanDays: Schema.NullOr(DayCount),
  bytes: Bytes,
  plannedAt: EpochSeconds,
  context: Schema.String,
});
export const PodmanPruneFacts = Schema.Struct({
  what: Prune,
  connection: Schema.String,
});
export const BytesFacts = Schema.Struct({ bytes: Bytes });

// Docker Desktop's disk image beyond what Docker holds, worth a word.
const VM_SLACK_REPORTED = 5_000_000_000;

const PRUNED: Readonly<Record<Prune, (days: DayCount) => string>> = {
  DanglingImages: () => "untagged images no container uses",
  UnusedImages: (days) => `images no container uses, older than ${days} days`,
  BuildCache: (days) => `build cache unused for ${days} days`,
};

const pruned = (what: Prune, days: DayCount) => PRUNED[what](days);

type Target = ActionProposal["targets"][0];

const dockerPrune =
  (instance: Instance, target: Target, context: string) =>
  (estimate: PruneEstimate, now: EpochSeconds) =>
    proposalOf({
      owner: instance.owner,
      kind: PRUNE_KINDS[estimate.what],
      target,
      effect: {
        _tag: "ToolCommand",
        argv: pruneArgv(context, estimate.what, estimate.olderThanDays),
        cwd: null,
      },
      frees: { _tag: "Known", bytes: Bytes.make(estimate.bytes) },
      facts: {
        what: estimate.what,
        olderThanDays: estimate.olderThanDays,
        bytes: estimate.bytes,
        plannedAt: now,
        context,
      },
      mode: defaultMode,
      guards: [{ _tag: "ToolAvailable", tool: "docker" }],
      risk: estimate.what === "DanglingImages" ? "Low" : "Medium",
      regenerates: estimate.what === "BuildCache" ? "Rebuilt" : "Redownloaded",
      why: `${instance.owner.label}: remove ${pruned(estimate.what, estimate.olderThanDays ?? DOCKER_DAYS)} with Docker's own prune; they are pulled or built again when needed.`,
    });

// Volumes, and Docker Desktop's disk image beyond Docker's data: shown only.
const reports = (owned: OwnedView, instance: Instance, target: Target, rows: Usage["rows"]) => {
  const volumes = sizeOf(rows, "Local Volumes");
  const slack = owned.total.bytes - totalOf(rows);
  const found: Array<ActionProposal> = [];
  if (volumes > 0) {
    const why = `Volumes hold your containers' data (${human(volumes)}): never pruned; remove ones you no longer need with docker volume rm.`;
    found.push(
      reportOf({ owner: instance.owner, kind: Volumes, target, facts: { bytes: volumes }, why }),
    );
  }
  if (instance.kind === "dockerDesktop" && slack > VM_SLACK_REPORTED) {
    const why = `Docker Desktop's disk image holds ${human(slack)} beyond what Docker reports and no command shrinks it: lower its size in Docker Desktop → Settings → Resources.`;
    found.push(
      reportOf({ owner: instance.owner, kind: VmDisk, target, facts: { bytes: slack }, why }),
    );
  }
  return found;
};

// What an instance's defaults are, with what Docker said it holds (its
// detail makes the instance's graph: graph.ts); null when not asked or not
// answered.
interface Defaults {
  readonly proposals: ReadonlyArray<ActionProposal>;
  readonly usage: Usage | null;
}

const only = (proposals: ReadonlyArray<ActionProposal>): Defaults => ({ proposals, usage: null });

const dockerProposals = (
  owned: OwnedView,
  instance: Instance,
  target: Target,
  context: SurveyContext,
) =>
  Effect.gen(function* () {
    if (instance.context === null) return only([]);
    const found = yield* usage(instance.context, context.now, dockerDaysIn(context));
    if (found === null) return only([]);
    const prune = dockerPrune(instance, target, instance.context);
    const prunes = found.prunes
      .filter((estimate) => estimate.bytes > 0)
      .map((estimate) => prune(estimate, context.now));
    return {
      proposals: [...prunes, ...reports(owned, instance, target, found.rows)],
      usage: found,
    } satisfies Defaults;
  });

const podmanProposals = (instance: Instance, target: Target, days: DayCount) => {
  const connection = instance.connection;
  if (connection === null) return [];
  return (["DanglingImages", "UnusedImages"] as const).map((what) =>
    proposalOf({
      owner: instance.owner,
      kind: PODMAN_KINDS[what],
      target,
      effect: {
        _tag: "ToolCommand",
        argv: podmanPruneArgv(connection, what, days),
        cwd: null,
      },
      frees: { _tag: "Unknown" },
      facts: { what, connection },
      mode: defaultMode,
      guards: [{ _tag: "ToolAvailable", tool: "podman" }],
      risk: what === "DanglingImages" ? "Low" : "Medium",
      regenerates: "Redownloaded",
      why: `${instance.owner.label}: remove ${pruned(what, days)} with Podman's own prune; they are pulled again when needed.`,
    }),
  );
};

const notice = (instance: Instance, target: Target, why: string) =>
  reportOf({
    owner: instance.owner,
    kind: EngineNotice,
    target,
    facts: { bytes: 0 },
    mode: defaultMode,
    why,
  });

// The instance's default: its prunes when it runs, a note otherwise.
const defaults = (owned: OwnedView, instance: Instance, target: Target, context: SurveyContext) =>
  Effect.gen(function* () {
    if (instance.state === "Stopped") {
      return only([
        notice(
          instance,
          target,
          `${instance.owner.label} is stopped: start it to prune its unused images and build cache.`,
        ),
      ]);
    }
    if (instance.state === "Unknown") {
      return only([
        notice(
          instance,
          target,
          `Could not tell whether ${instance.owner.label} runs: start it to prune its unused images.`,
        ),
      ]);
    }
    if (instance.kind === "podman") {
      return only(podmanProposals(instance, target, dockerDaysIn(context)));
    }
    return yield* dockerProposals(owned, instance, target, context);
  });

// An owner's proposals, with the instance it is and what Docker said it
// holds (null for a path rule's owner, or when not asked).
export interface Offered extends Defaults {
  readonly instance: Instance | null;
}

export const offered = (
  owned: OwnedView,
  context: SurveyContext,
): Effect.Effect<Offered, never, DriverEnv> =>
  Effect.gen(function* () {
    if (owned.claims.some((one) => one.claim.evidence[0]?._tag === "PathRule")) {
      const found = yield* Effect.forEach(owned.claims, (one) =>
        ruleProposal(one, owned, context, ID),
      );
      const proposals = found.filter((proposal) => proposal !== null);
      return { proposals, usage: null, instance: null };
    }
    const { instances } = yield* detect(context.home);
    const instance = instances.find((one) => one.owner.key === owned.owner.key);
    const target = instance?.paths[0];
    if (instance === undefined || target === undefined) {
      return { proposals: [], usage: null, instance: null };
    }
    const first = yield* defaults(owned, instance, target, context);
    const kept = context.config?.docker.keep.includes(owned.owner.key) ?? false;
    const deeper = deeperProposals(owned, instance, first.proposals[0] ?? null, {
      now: context.now,
      kept,
    });
    return { proposals: [...first.proposals, ...deeper], usage: first.usage, instance };
  });

export const propose = (
  owned: OwnedView,
  context: SurveyContext,
): Effect.Effect<ReadonlyArray<ActionProposal>, never, DriverEnv> =>
  Effect.map(offered(owned, context), (made) => made.proposals);
