// Its folders are Sealed claims: deleting inside them deletes in the cloud, so no other driver may
// claim there and the engine refuses any Trash that reaches into one. Their size is local bytes only
// (the walker never downloads a placeholder). An eviction acts in its folder, never removing it.
// Laws: tests/oracles/refusal.oracle.test.ts (R1)
import { Effect } from "effect";
import type { Driver, FactsSchema, OwnedView, SurveyContext } from "../../driver.ts";
import { decodeFacts, executeEffect, verifyWith } from "../../effects.ts";
import { type ActionKind } from "../../ids.ts";
import { type Held, Notice, NoticeFacts, notice } from "../shared/proposals.ts";
import { decimal, measureFootprint } from "./dataless.ts";
import { DEFAULT_CLOUD_IDLE_DAYS } from "./section.ts";
import {
  Evict,
  EvictFacts,
  evictorRefusal,
  executeEviction,
  icloudEviction,
  type Idle,
  providerEvictions,
} from "./evictions.ts";
import { partClaims, partsGraph } from "../shared/parts.ts";
import { duplicateDomains } from "./providers.ts";
import { cloudClaims, ICLOUD } from "./roots.ts";
import { identityOf } from "../manifest.ts";

const IDENTITY = identityOf("cloud");
const ID = IDENTITY.id;

const ICLOUD_SETTINGS =
  "x-apple.systempreferences:com.apple.systempreferences.AppleIDSettings:icloud";

const hintFor = (owned: OwnedView) =>
  owned.owner.key === ICLOUD.key
    ? "Free space with Finder → Remove Download, or System Settings → Apple Account → iCloud → Optimize Mac Storage."
    : `Free space in ${owned.owner.label}'s settings, or in Finder with Remove Download.`;

const filesNotice = (owned: OwnedView, one: Held) =>
  Effect.gen(function* () {
    const cloud = yield* measureFootprint(one.claim.path, one.own.bytes);
    const figures =
      cloud === null
        ? ""
        : `${decimal(cloud.localBytes)} on this Mac, at least ${decimal(cloud.cloudOnlyBytes)} in the cloud only. `;
    return notice({
      owner: owned.owner,
      target: one.claim.path,
      hint: `${figures}${hintFor(owned)}`,
      open: owned.owner.key === ICLOUD.key ? ICLOUD_SETTINGS : one.claim.path,
      regenerates: "Redownloaded",
      facts: cloud === null ? {} : { ...cloud },
    });
  });

const duplicateNotices = (owned: OwnedView, files: ReadonlyArray<Held>) => {
  const names = files.map((one) => one.claim.path.split("/").at(-1) ?? "");
  const first = files[0]?.claim.path;
  if (first === undefined) return [];
  return duplicateDomains(names).map((group) =>
    notice({
      owner: owned.owner,
      target: first,
      detail: "duplicate",
      hint: `${group.join(" and ")} look like one account signed in twice: remove the stale one in ${owned.owner.label}.`,
    }),
  );
};

const idleOf = (context: SurveyContext): Idle => ({
  days: context.config?.cloud.idleDays ?? DEFAULT_CLOUD_IDLE_DAYS,
  now: context.now,
});

const desktopNotice = (owned: OwnedView, one: Held) =>
  notice({
    owner: owned.owner,
    target: one.claim.path,
    hint: "iCloud keeps this folder (Desktop & Documents Folders): deleting here deletes in iCloud and on your other devices.",
    open: ICLOUD_SETTINGS,
  });

const propose = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const files = owned.claims.filter((one) => one.claim.facet === "Files");
    const notices = yield* Effect.forEach(files, (one) => filesNotice(owned, one));
    const idle = idleOf(context);
    const providers = yield* Effect.forEach(files, (one) => providerEvictions(owned, one, idle));
    const items = owned.claims.filter((one) => one.claim.facet === "Item");
    const evicted = yield* Effect.forEach(items, (one) => icloudEviction(owned, one, idle));
    const evictions = [...providers.flat(), ...evicted.filter((one) => one !== null)];
    const desktop = owned.claims
      .filter((one) => one.claim.facet === "Desktop & Documents")
      .map((one) => desktopNotice(owned, one));
    return [...notices, ...duplicateNotices(owned, files), ...evictions, ...desktop];
  });

export const cloudDriver: Driver = {
  ...IDENTITY,
  platforms: ["darwin"],
  actions: new Map<ActionKind, FactsSchema>([
    [Evict, EvictFacts],
    [Notice, NoticeFacts],
  ]),
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover: (context) => Effect.map(cloudClaims(context), partClaims),
  propose,
  graph: partsGraph(propose),
  verify: (action, context) =>
    Effect.gen(function* () {
      yield* decodeFacts(cloudDriver, action);
      return yield* verifyWith(action, context, evictorRefusal(action));
    }),
  execute: (action) =>
    action.effect._tag === "Evict"
      ? executeEviction(action.effect.paths)
      : executeEffect(ID, action),
};
