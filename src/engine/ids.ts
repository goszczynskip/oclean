// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";

// A driver, such as "packageManagers" or "appFootprint".
export const DriverId = Schema.String.check(
  Schema.isPattern(/^[a-z][A-Za-z0-9]*$/, { expected: "a driver id such as appFootprint" }),
).pipe(Schema.brand("DriverId"));
export type DriverId = typeof DriverId.Type;

// One owner within a driver, stable from one survey to the next: a bundle id,
// "pnpm", "icloud", "leftover:com.vendor.app". Unique per driver only.
export const OwnerKey = Schema.NonEmptyString.pipe(Schema.brand("OwnerKey"));
export type OwnerKey = typeof OwnerKey.Type;

// A rule of the ported path knowledge, such as "npm-cache".
export const RuleId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { expected: "a rule id such as npm-cache" }),
).pipe(Schema.brand("RuleId"));
export type RuleId = typeof RuleId.Type;

// What a driver can do, named by the driver: "ClearCaches", "PruneStore".
export const ActionKind = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Za-z]*$/, { expected: "an action kind such as ClearCaches" }),
).pipe(Schema.brand("ActionKind"));
export type ActionKind = typeof ActionKind.Type;

// One proposal of one survey: `<driver>/<owner>/<kind>[/<detail>]`.
export const ActionId = Schema.NonEmptyString.pipe(Schema.brand("ActionId"));
export type ActionId = typeof ActionId.Type;

// An Apple developer team, as codesign prints it (TeamIdentifier=…).
export const TeamId = Schema.String.check(
  Schema.isPattern(/^[A-Z0-9]{10}$/, { expected: "a ten-character team id" }),
).pipe(Schema.brand("TeamId"));
export type TeamId = typeof TeamId.Type;

// An app group from the application-groups entitlement: "TEAMID.name" or
// "group.name".
export const AppGroupId = Schema.NonEmptyString.pipe(Schema.brand("AppGroupId"));
export type AppGroupId = typeof AppGroupId.Type;

// The platforms a driver supports, as Node's process.platform names them.
export const Platform = Schema.Literals(["darwin", "linux", "win32"]);
export type Platform = typeof Platform.Type;

// A node of an owner's graph (graph.ts), unique within its owner and stable
// from one survey to the next: "repo", "worktree:/path", "branch:feat".
export const NodeId = Schema.NonEmptyString.pipe(Schema.brand("NodeId"));
export type NodeId = typeof NodeId.Type;
