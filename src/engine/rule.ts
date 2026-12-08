// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Match, Schema } from "effect";
import { expandTilde } from "../domain/config.ts";
import { selectsForDeletion } from "../domain/pathPattern.ts";
import { AbsolutePath, BundleId, DayCount, EpochSeconds } from "../domain/primitives.ts";
import { Regenerates, Risk } from "./action.ts";
import { type Guard, toolIdle, xcodeIdle } from "./guard.ts";
import { DriverId, OwnerKey, RuleId } from "./ids.ts";

export const RuleOwner = Schema.Union([
  // An app's data: the app-footprint driver claims it for the installed app.
  Schema.TaggedStruct("App", { bundleIds: Schema.NonEmptyArray(BundleId), name: Schema.String }),
  // A tool's data: the named driver claims it.
  Schema.TaggedStruct("Tool", { driver: DriverId, key: OwnerKey, label: Schema.String }),
]);
export type RuleOwner = typeof RuleOwner.Type;

// What kind of data the folder holds (the UI's word for it).
export const DataKind = Schema.Literals(["Cache", "Logs", "BuildProducts", "Downloads", "Temp"]);
export type DataKind = typeof DataKind.Type;

// Guards a rule asks for; the paths come from the match.
export const GuardTemplate = Schema.Union([
  // The rule owner's app (and its helpers) not running.
  Schema.TaggedStruct("AppNotRunning", {}),
  Schema.TaggedStruct("ToolNotRunning", { names: Schema.NonEmptyArray(Schema.String) }),
  Schema.TaggedStruct("XcodeIdle", {}),
  Schema.TaggedStruct("NoBootedSimulator", {}),
  Schema.TaggedStruct("NoOpenHandles", {}),
  // Nothing inside changed for this many days.
  Schema.TaggedStruct("IdleFor", { days: DayCount }),
]);
export type GuardTemplate = typeof GuardTemplate.Type;

const ActionTemplate = Schema.Union([
  // Each entry inside the folder to the Trash; the folder stays (Mole's `dir/*`).
  Schema.TaggedStruct("TrashContents", {}),
  // The tool's own command; ToolAvailable is added for its first word.
  Schema.TaggedStruct("ToolCommand", { argv: Schema.NonEmptyArray(Schema.String) }),
  Schema.TaggedStruct("ReportOnly", { hint: Schema.String }),
]);
type ActionTemplate = typeof ActionTemplate.Type;

export const PathRule = Schema.Struct({
  id: RuleId,
  owner: RuleOwner,
  // A glob: ~ is the home folder; * stays within one path segment.
  pattern: Schema.String.check(Schema.isPattern(/^~?\//, { expected: "~/… or /…" })),
  kind: DataKind,
  regenerates: Regenerates,
  risk: Risk,
  guards: Schema.Array(GuardTemplate),
  action: ActionTemplate,
  // Where the knowledge came from: "mole:<file>:<line>".
  source: Schema.String.check(
    Schema.isPattern(/^mole:[^:]+:\d+$/, { expected: "mole:<file>:<line>" }),
  ),
});
export type PathRule = typeof PathRule.Type;

// How much of the pattern is literal: the more, the more specific.
const literalLength = (pattern: string) => {
  const glob = pattern.search(/[*?[{]/);
  return glob === -1 ? pattern.length : glob;
};

// The most specific rule naming `path` exactly; null when none does.
export const ruleFor = (
  path: AbsolutePath,
  rules: ReadonlyArray<PathRule>,
  home: AbsolutePath,
): PathRule | null => {
  const matching = rules.filter((rule) =>
    selectsForDeletion(path, expandTilde(rule.pattern, home)),
  );
  const best = matching.toSorted((a, b) => literalLength(b.pattern) - literalLength(a.pattern));
  return best[0] ?? null;
};

export const rulesOf = (rules: ReadonlyArray<PathRule>, driver: DriverId) =>
  rules.filter((rule) => rule.owner._tag === "Tool" && rule.owner.driver === driver);

// What the app's guard names: its bundle ids and nothing else known yet.
const appGuard = (owner: RuleOwner): Guard => ({
  _tag: "ProcessNotRunning",
  bundleIds: owner._tag === "App" ? owner.bundleIds : [],
  names: [],
  bundlePaths: [],
});

const DAY = 86_400;

// The guards of a rule for one matched folder, planned at `now`.
export const guardsFor = (
  rule: PathRule,
  target: AbsolutePath,
  now: EpochSeconds,
): ReadonlyArray<Guard> => {
  const paths = [target] as const;
  const fromTemplate = (template: GuardTemplate): Guard =>
    Match.valueTags(template, {
      AppNotRunning: () => appGuard(rule.owner),
      ToolNotRunning: ({ names }) => toolIdle(...names),
      XcodeIdle: () => xcodeIdle,
      NoBootedSimulator: (): Guard => ({ _tag: "NoBootedSimulator" }),
      NoOpenHandles: (): Guard => ({ _tag: "NoOpenHandles", paths }),
      IdleFor: ({ days }): Guard => ({
        _tag: "NotModifiedSince",
        paths,
        since: EpochSeconds.make(Math.max(0, now - days * DAY)),
      }),
    });
  const tool: ReadonlyArray<Guard> =
    rule.action._tag === "ToolCommand"
      ? [{ _tag: "ToolAvailable", tool: rule.action.argv[0] }]
      : [];
  return [{ _tag: "NotProtected", paths }, ...tool, ...rule.guards.map(fromTemplate)];
};
