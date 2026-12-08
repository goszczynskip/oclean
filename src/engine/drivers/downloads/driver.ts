// Nothing when ~/Downloads leads elsewhere (a cloud folder, another disk). `sources.downloads` is
// off until the owner turns it on. Opening an item moves its last use; an item changed or moved in
// within its threshold (Host.changedSince: a move sets only the status time) is not idle.
import { Effect, Schema } from "effect";
import { type AbsolutePath, DAY_SECONDS, EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import { type Driver, type FactsSchema, type OwnedView, type SurveyContext } from "../../driver.ts";
import { decodeFacts, executeEffect, verifyWith } from "../../effects.ts";
import type { Guard } from "../../guard.ts";
import { Host } from "../../host.ts";
import { ActionKind } from "../../ids.ts";
import { claimOf, owner, under } from "../shared/claims.ts";
import { lastUses } from "../shared/lastUsed.ts";
import { partClaims, partsGraph } from "../shared/parts.ts";
import { freesOf, type Held, trashProposal } from "../shared/proposals.ts";
import { stillAsPlanned } from "../shared/recheck.ts";
import { archiveStem, kindOf } from "./kinds.ts";
import { identityOf } from "../manifest.ts";
import { DEFAULT_DOWNLOADS_IDLE_DAYS, DEFAULT_DOWNLOADS_INSTALLER_DAYS } from "./section.ts";

const IDENTITY = identityOf("downloads");
const ID = IDENTITY.id;
const DOWNLOADS = owner(ID, "downloads", "Downloads");

const TrashUsedInstaller = ActionKind.make("TrashUsedInstaller");
const TrashIdleDownload = ActionKind.make("TrashIdleDownload");
const UsedFacts = Schema.Struct({ plannedAt: EpochSeconds, lastUsed: EpochSeconds });

const ITEM_FACETS = new Set(["Installer", "OpenedArchive", "File"]);

const discover = (context: SurveyContext) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const root = under(context.home, "Downloads");
    if (!(yield* host.exists(root)) || (yield* host.realPath(root)) !== root) return [];
    const names = yield* host.list(root);
    const siblings = new Set(names);
    const evidence = { _tag: "Name", name: "Downloads", source: root } as const;
    const items = names.flatMap((name) => {
      const kind = kindOf(name, siblings);
      if (kind === "Skipped") return [];
      return [claimOf({ path: under(root, name), owner: DOWNLOADS, evidence, facet: kind })];
    });
    return partClaims([
      claimOf({ path: root, owner: DOWNLOADS, evidence, facet: "Folder" }),
      ...items,
    ]);
  });

const daysOf = (seconds: number) => Math.floor(seconds / DAY_SECONDS);

const guardsOf = (path: AbsolutePath, now: EpochSeconds): ReadonlyArray<Guard> => [
  { _tag: "NotCloudFolder", paths: [path] },
  { _tag: "NoOpenHandles", paths: [path] },
  { _tag: "NotModifiedSince", paths: [path], since: now },
];

const nameOf = (path: AbsolutePath) => path.split("/").at(-1) ?? path;

const installerWhy = (one: Held, idle: number) => {
  const name = nameOf(one.claim.path);
  const stem = archiveStem(name);
  return one.claim.facet === "OpenedArchive" && stem !== null
    ? `${name}: extracted next to it (${stem}) and left alone for ${idle} days.`
    : `${name}: an installer left alone for ${idle} days; its maker offers it again if you need it.`;
};

interface Judged {
  readonly one: Held;
  readonly used: EpochSeconds;
}

const proposalFor = (judged: Judged, context: SurveyContext): ActionProposal | null => {
  const { one, used } = judged;
  const idle = daysOf(context.now - used);
  const installerDays = context.config?.downloads.installerDays ?? DEFAULT_DOWNLOADS_INSTALLER_DAYS;
  const idleDays = context.config?.downloads.idleDays ?? DEFAULT_DOWNLOADS_IDLE_DAYS;
  const base = {
    owner: DOWNLOADS,
    frees: freesOf([one.own]),
    guards: guardsOf(one.claim.path, context.now),
    facts: { plannedAt: context.now, lastUsed: used },
  };
  if (one.claim.facet !== "File" && idle >= installerDays) {
    const why = installerWhy(one, idle);
    const proposal = trashProposal([one.claim.path], {
      ...base,
      kind: TrashUsedInstaller,
      risk: "Low",
      regenerates: "Redownloaded",
      why,
    });
    return { ...proposal, preselect: true };
  }
  if (idle < idleDays) return null;
  const name = nameOf(one.claim.path);
  const proposal = trashProposal([one.claim.path], {
    ...base,
    kind: TrashIdleDownload,
    risk: "High",
    regenerates: "Lost",
    why: `${name}: not opened or changed for ${idle} days.`,
  });
  return {
    ...proposal,
    preselect: false,
    details: `${name} is your own file: it goes to the Trash, and nothing downloads it again once the Trash is emptied.`,
  };
};

// Nothing changed or moved in at or below it within the days its kind waits; one that cannot be
// told is kept.
const quietFor = (proposal: ActionProposal, context: SurveyContext) =>
  Effect.gen(function* () {
    const days =
      proposal.kind === TrashUsedInstaller
        ? (context.config?.downloads.installerDays ?? DEFAULT_DOWNLOADS_INSTALLER_DAYS)
        : (context.config?.downloads.idleDays ?? DEFAULT_DOWNLOADS_IDLE_DAYS);
    const since = EpochSeconds.make(context.now - days * DAY_SECONDS);
    return (yield* (yield* Host).changedSince(proposal.targets[0], since)) === false;
  });

const propose = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const items = owned.claims
      .filter((one) => ITEM_FACETS.has(one.claim.facet ?? ""))
      .toSorted((a, b) => (a.claim.path < b.claim.path ? -1 : 1));
    const uses = yield* lastUses(items.map((one) => one.claim.path));
    const proposals = items.flatMap((one) => {
      const used = uses.get(one.claim.path);
      if (used === undefined) return [];
      return proposalFor({ one, used }, context) ?? [];
    });
    return yield* Effect.filter(proposals, (proposal) => quietFor(proposal, context));
  });

// Opened or changed since it was planned: its last use moved.
const usedSince = (action: ActionProposal, plannedUse: EpochSeconds) =>
  Effect.gen(function* () {
    const target = action.targets[0];
    const now = (yield* lastUses([target])).get(target);
    if (now === undefined) return `could not tell when ${target} was last used`;
    return now > plannedUse ? `${nameOf(target)} was used since it was planned` : null;
  });

// Changed, or another item moved in at its path, since it was planned.
const movedSince = (action: ActionProposal, plannedAt: EpochSeconds) =>
  Effect.gen(function* () {
    const target = action.targets[0];
    const changed = yield* (yield* Host).changedSince(target, plannedAt);
    if (changed === null) return `could not tell whether ${target} changed`;
    return changed ? `${nameOf(target)} changed or was moved in since it was planned` : null;
  });

const recheck = (action: ActionProposal) =>
  Effect.gen(function* () {
    const facts = yield* decodeFacts(downloadsDriver, action, UsedFacts);
    return (
      (yield* stillAsPlanned(action)) ??
      (yield* usedSince(action, facts.lastUsed)) ??
      (yield* movedSince(action, facts.plannedAt))
    );
  });

export const downloadsDriver: Driver = {
  ...IDENTITY,
  platforms: ["darwin"],
  actions: new Map<ActionKind, FactsSchema>([
    [TrashUsedInstaller, UsedFacts],
    [TrashIdleDownload, UsedFacts],
  ]),
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover,
  propose,
  graph: partsGraph(propose),
  verify: (action, context) => verifyWith(action, context, recheck(action)),
  execute: (action) => executeEffect(ID, action),
};
