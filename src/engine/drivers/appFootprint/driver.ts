// ClearCaches and Uninstall of one app overlap: both are shown, and what the owner sees as freeable
// counts the larger once (reclaim.ts).
import { Effect } from "effect";
import type { ActionProposal } from "../../action.ts";
import type { Driver, FactsSchema, OwnedView, OwnerGraph, SurveyContext } from "../../driver.ts";
import type { OwnerNode } from "../../graph.ts";
import { verifyWith } from "../../effects.ts";
import { type ActionKind, NodeId } from "../../ids.ts";
import { protectionReason } from "../../protection.ts";
import { keepingActions } from "./appActions.ts";
import { indexInventory } from "./appIndex.ts";
import { LEFTOVER, UNREADABLE } from "./claims.ts";
import { discoverFootprints } from "./discover.ts";
import { executeAction } from "./execute.ts";
import {
  AppFacts,
  ClearCaches,
  ClearOfflineCaches,
  LeftoverFacts,
  Notice,
  NoticeFacts,
  RemoveLeftovers,
  RemoveOldVersions,
  ResetApp,
  Uninstall,
  UninstallFacts,
} from "./facts.ts";
import { AppInventory } from "./inventory.ts";
import { leftoverActions } from "./leftovers.ts";
import { notice } from "./proposal.ts";
import { WITHHELD, withheld, WithheldFacts } from "../../withheld.ts";
import { isEndpointSecurity, officialUninstallerOf } from "./protection.ts";
import { keptAppReason, uninstallAction } from "./uninstall.ts";
import { recheck } from "./verify.ts";
import { identityOf } from "../manifest.ts";

const present = (found: ReadonlyArray<ActionProposal | null>) =>
  found.filter((one): one is ActionProposal => one !== null);

const forApp = (owned: OwnedView, context: SurveyContext, bundleKey: string) =>
  Effect.gen(function* () {
    const apps = yield* AppInventory;
    const index = indexInventory(yield* apps.inventory);
    const app = index.byId.get(bundleKey.toLowerCase());
    if (app === undefined) return [];
    const policy = yield* apps.policy;
    if (isEndpointSecurity(app.bundleId)) {
      const vendor = officialUninstallerOf(app.bundleId)?.vendor ?? "its vendor";
      const why =
        keptAppReason(app.bundleId, policy) ??
        `endpoint security: left alone; ${vendor}'s own uninstaller removes it`;
      return [withheld({ owner: owned.owner, kind: WITHHELD.apps, target: app.path, reason: why })];
    }
    const details = yield* apps.details(app);
    const uninstall = uninstallAction(owned, app, {
      index,
      details,
      policy,
      now: context.now,
      managed: context.managed ?? [],
      running: context.running,
    });
    return present([...keepingActions(owned, app, index, context), uninstall]);
  });

const unreadable = (owned: OwnedView) =>
  present([
    notice(
      owned,
      `${owned.claims.length} app folders cannot be read without Full Disk Access: grant it to see whose they are.`,
      "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
    ),
  ]);

// A removal reaching a protected path (a password manager's container) is
// not offered at all; the engine would refuse it anyway.
const offerable = (proposal: ActionProposal, context: SurveyContext) =>
  proposal.effect._tag === "ReportOnly" ||
  proposal.targets.every((path) => protectionReason(path, context) === null);

const proposeAll = (owned: OwnedView, context: SurveyContext) =>
  Effect.gen(function* () {
    const key = owned.owner.key as string;
    if (key === UNREADABLE) return unreadable(owned);
    if (key.startsWith(LEFTOVER)) {
      const { complete } = yield* (yield* AppInventory).inventory;
      return yield* leftoverActions(owned, context.now, complete);
    }
    // Shared groups and vendor teams: never removed with one app.
    if (key.includes(":")) return [];
    return yield* forApp(owned, context, key);
  });

const propose = (owned: OwnedView, context: SurveyContext) =>
  proposeAll(owned, context).pipe(
    Effect.map((found) => found.filter((one) => offerable(one, context))),
  );

// An app is one node of its own graph: its uninstall (or, gone, the removal
// of what it left) removes it whole; its other actions act inside it.
const APP_NODE = NodeId.make("app");
const REMOVES_WHOLE: ReadonlySet<string> = new Set([Uninstall, RemoveLeftovers]);

const graph = (owned: OwnedView, context: SurveyContext) =>
  Effect.map(propose(owned, context), (proposals): OwnerGraph => {
    const whole = proposals.filter((one) => REMOVES_WHOLE.has(one.kind));
    if (whole.length === 0) return { nodes: [], proposals };
    const node: OwnerNode = {
      id: APP_NODE,
      parent: null,
      label: owned.owner.label,
      facts: { _tag: "Part", kind: "App" },
    };
    const placed = proposals.map((one) =>
      REMOVES_WHOLE.has(one.kind)
        ? Object.assign({}, one, { node: { id: APP_NODE, whole: true } })
        : one,
    );
    return { nodes: [node], proposals: placed };
  });

export const appFootprintDriver: Driver = {
  ...identityOf("appFootprint"),
  platforms: ["darwin"],
  actions: new Map<ActionKind, FactsSchema>([
    [ClearCaches, AppFacts],
    [ClearOfflineCaches, AppFacts],
    [RemoveOldVersions, AppFacts],
    [ResetApp, AppFacts],
    [Uninstall, UninstallFacts],
    [RemoveLeftovers, LeftoverFacts],
    [Notice, NoticeFacts],
    [WITHHELD.apps, WithheldFacts],
  ]),
  availability: Effect.succeed({ _tag: "Available", version: "built-in" }),
  discover: (context) =>
    Effect.gen(function* () {
      const inventory = yield* (yield* AppInventory).inventory;
      return yield* discoverFootprints(context, indexInventory(inventory));
    }),
  propose,
  graph,
  verify: (action, context) => verifyWith(action, context, recheck(action)),
  execute: executeAction,
};
