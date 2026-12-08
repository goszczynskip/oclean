// Owner decision 5 (engine/leftovers.ts). Unknown age ⇒ keep; an incomplete inventory, something
// unreadable (no Full Disk Access), or Spotlight finding the app elsewhere ⇒ a notice only.
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12: is_bundle_orphaned and its 30-day stale walk
// (lib/clean/apps.sh:862-962), Spotlight confirmation (timeout ⇒ keep).
import { Effect, Schema } from "effect";
import { BundleId, EpochSeconds } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import type { OwnedView } from "../../driver.ts";
import type { Guard } from "../../guard.ts";
import { Host } from "../../host.ts";
import { AppGroupId, TeamId } from "../../ids.ts";
import { LEFTOVER } from "./claims.ts";
import { type LeftoverFacts, RemoveLeftovers } from "./facts.ts";
import { notice, outermost, trashProposal } from "./proposal.ts";
import { LEFTOVER_IDLE_DAYS, type LeftoverStanding, withStanding } from "../../leftovers.ts";

const DAY = 86_400;

type Age = "Idle" | "Recent" | "Unknown";

// Whether anything at or below the paths changed in the last 30 days: one
// bounded `find` that stops at the first recent file, not counting a time in the future (an
// expiry an app stamps on its cache, newest.ts C3). A failure (an unreadable folder inside) is
// Unknown, never Idle.
const ageOf = (paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const minutes = String(LEFTOVER_IDLE_DAYS * 24 * 60);
    return yield* host
      .run(["find", ...paths, "-mmin", `-${minutes}`, "-mmin", "+0", "-print", "-quit"])
      .pipe(
        Effect.map((said): Age => (said.trim() === "" ? "Idle" : "Recent")),
        Effect.orElseSucceed((): Age => "Unknown"),
      );
  });

// Where Spotlight finds a bundle with this id; empty when none, null when it
// could not tell (then OwnerAbsent asks again before anything runs).
export const spotlight = (identity: string) =>
  Effect.gen(function* () {
    if (!Schema.is(BundleId)(identity) || identity.includes("'")) return [];
    const said = yield* (yield* Host)
      .run(["mdfind", `kMDItemCFBundleIdentifier == '${identity}'`])
      .pipe(Effect.orElseSucceed(() => null));
    return said === null ? null : said.split("\n").filter((line) => line.trim() !== "");
  });

// What OwnerAbsent must find absent: the id, the team its container names,
// the groups it is.
const absent = (owned: OwnedView, identity: string): Guard => {
  const teams = owned.claims.flatMap((one) =>
    one.claim.evidence.flatMap((evidence) => (evidence._tag === "TeamId" ? [evidence.teamId] : [])),
  );
  const groups = owned.claims
    .filter((one) => one.claim.path.includes("/Library/Group Containers/"))
    .map((one) => AppGroupId.make(one.claim.path.split("/").at(-1) ?? identity));
  const team = identity.split(".")[0] ?? "";
  return {
    _tag: "OwnerAbsent",
    bundleIds: Schema.is(BundleId)(identity) ? [identity] : [],
    teamIds: [...new Set([...teams, ...(Schema.is(TeamId)(team) ? [team] : [])])],
    groups,
  };
};

const STANDING: Readonly<Record<Age, LeftoverStanding>> = {
  Idle: "Idle",
  Recent: "Recent",
  Unknown: "ReportOnly",
};

const removal = (owned: OwnedView, identity: string, age: Age, now: EpochSeconds) => {
  const idle = age === "Idle";
  const idleSince = EpochSeconds.make(idle ? Math.max(0, now - LEFTOVER_IDLE_DAYS * DAY) : now);
  const [first, ...rest] = outermost(owned.claims);
  if (first === undefined) return null;
  const facts: LeftoverFacts = { identity, idleSince, recent: !idle };
  const unchanged: Guard = { _tag: "NotModifiedSince", paths: [first, ...rest], since: idleSince };
  const why = idle
    ? `Left behind by ${identity}, which is no longer installed, and unused for ${LEFTOVER_IDLE_DAYS} days.`
    : `${identity} is no longer installed, but something here changed in the last ${LEFTOVER_IDLE_DAYS} days.`;
  const proposal = trashProposal(owned, RemoveLeftovers, owned.claims, {
    risk: "Medium",
    regenerates: "Lost",
    facts,
    guards: [absent(owned, identity), unchanged],
    why,
    // Idle for 30 days from a complete inventory: ticked (a recent one never is).
    preselect: true,
  });
  return proposal === null ? null : withStanding(proposal, STANDING[age], true);
};

export const leftoverActions = (owned: OwnedView, now: EpochSeconds, complete: boolean) =>
  Effect.gen(function* () {
    const identity =
      owned.claims
        .flatMap((one) => one.claim.evidence)
        .map((evidence) => {
          if (evidence._tag === "ContainerMetadata") return evidence.identifier;
          if (evidence._tag === "LaunchAgentProgram") return evidence.label;
          return evidence._tag === "Name" ? evidence.name : null;
        })
        .find((one) => one !== null) ?? owned.owner.key.slice(LEFTOVER.length);
    if (!complete) {
      return notice(
        owned,
        `Maybe left behind by ${identity}: the app list is incomplete, so we cannot tell whether it is installed.`,
      );
    }
    if (owned.total.unreadable.length > 0) {
      return notice(
        owned,
        `Maybe left behind by ${identity}: part of it cannot be read without Full Disk Access.`,
      );
    }
    const found = yield* spotlight(identity);
    if (found !== null && found.length > 0) {
      return notice(owned, `${identity} is installed at ${found[0]}: not a leftover.`);
    }
    return removal(owned, identity, yield* ageOf(outermost(owned.claims)), now);
  }).pipe(Effect.map((one): ReadonlyArray<ActionProposal> => (one === null ? [] : [one])));
