// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { AbsolutePath, BundleId, Bytes, EpochSeconds } from "../../../domain/primitives.ts";
import { ActionKind } from "../../ids.ts";

export const ClearCaches = ActionKind.make("ClearCaches");
export const ClearOfflineCaches = ActionKind.make("ClearOfflineCaches");
export const RemoveOldVersions = ActionKind.make("RemoveOldVersions");
export const ResetApp = ActionKind.make("ResetApp");
export const Uninstall = ActionKind.make("Uninstall");
export const RemoveLeftovers = ActionKind.make("RemoveLeftovers");
// Report only: what the owner can do elsewhere, or why nothing is offered.
export const Notice = ActionKind.make("Notice");

export const AppFacts = Schema.Struct({
  bundleId: BundleId,
  path: AbsolutePath,
});
export type AppFacts = typeof AppFacts.Type;

// How the bundle leaves: the Trash, Finder (asks for the password), or the
// cask's own `brew uninstall --cask --zap` first.
export const UninstallVia = Schema.Literals(["Trash", "Finder", "Homebrew"]);
export type UninstallVia = typeof UninstallVia.Type;

export const UninstallFacts = Schema.Struct({
  bundleId: BundleId,
  path: AbsolutePath,
  lastUsed: Schema.NullOr(EpochSeconds),
  bytes: Bytes,
  needsPassword: Schema.Boolean,
  via: UninstallVia,
  cask: Schema.NullOr(Schema.String),
  // Labels booted out before anything is removed.
  launchAgents: Schema.Array(Schema.String),
  // Group containers it takes: only while no other installed app lists them.
  groups: Schema.Array(Schema.String),
});
export type UninstallFacts = typeof UninstallFacts.Type;

export const LeftoverFacts = Schema.Struct({
  identity: Schema.String,
  // Nothing inside changed after this: 30 days before planning when idle,
  // the planning time itself for a recent leftover.
  idleSince: EpochSeconds,
  recent: Schema.Boolean,
});
export type LeftoverFacts = typeof LeftoverFacts.Type;

export const NoticeFacts = Schema.Struct({ reason: Schema.String });
