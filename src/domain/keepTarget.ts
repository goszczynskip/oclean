// A step asks its driver what it keeps (drivers/manifest.ts `keep`), so keeping and withdrawing agree.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { keepHookOf } from "../engine/drivers/manifest.ts";
import { AbsolutePath, BundleId } from "./primitives.ts";
import type { StepSpec } from "./step.ts";
import type { DriverStepSpec } from "../engine/stepBridge.ts";

// Things other than repositories and apps, each kept by a key its kind
// defines. See `keepTargetOf` below.
export const KeyedHoldKind = Schema.Literals([
  // A branch, by `<repo>#<branch>` (the repos driver's keep hook).
  "Branch",
  // A driver's action, by `<driver>/<owner>/<kind>` (keepTarget.ts actionKey).
  "Action",
]);
export type KeyedHoldKind = typeof KeyedHoldKind.Type;

export const KeepTarget = Schema.Union([
  Schema.TaggedStruct("Repo", { path: AbsolutePath }),
  Schema.TaggedStruct("App", { bundleId: BundleId, path: Schema.NullOr(AbsolutePath) }),
  Schema.TaggedStruct("Keyed", { kind: KeyedHoldKind, key: Schema.String, label: Schema.String }),
]);
export type KeepTarget = typeof KeepTarget.Type;

const keyed = (kind: KeyedHoldKind, key: string, label: string): KeepTarget => ({
  _tag: "Keyed",
  kind,
  key,
  label,
});

// A branch is kept by its repository and name, locally and on remotes alike.
export const branchKey = (repoPath: AbsolutePath, branch: string) => `${repoPath}#${branch}`;

// A driver's action is kept by what it is, whatever paths it touches this
// time: `<driver>/<owner>/<kind>`, such as "appFootprint/com.tinyspeck.slackmacgap/ClearCaches".
export const actionKey = (spec: Pick<DriverStepSpec, "driver" | "owner" | "kind">) =>
  `${spec.driver}/${spec.owner.key}/${spec.kind}`;

const actionLabel = (spec: DriverStepSpec) => `${spec.owner.label} (${spec.kind})`;

// What keeping a driver's step holds, when it is more than the action itself:
// null keeps it by what it is. Each driver's own (drivers/manifest.ts).
export type KeepHook = (
  subject: AbsolutePath,
  spec: Pick<DriverStepSpec, "kind" | "facts">,
) => KeepTarget | null;

// A repos step is about its repository or worktree, a branch's by the
// branch; an archive's by its repository; an app's uninstall by the app.
// What they hold is what the drivers themselves respect (repos.keep, apps.keep
// and the holds); any other action is kept by what it is.
export const keepTargetOf = (subject: AbsolutePath, spec: StepSpec): KeepTarget =>
  keepHookOf(spec.driver)?.(subject, spec) ?? keyed("Action", actionKey(spec), actionLabel(spec));

export const sameTarget = (a: KeepTarget, b: KeepTarget): boolean => {
  if (a._tag === "Repo" && b._tag === "Repo") return a.path === b.path;
  if (a._tag === "App" && b._tag === "App") return a.bundleId === b.bundleId;
  if (a._tag === "Keyed" && b._tag === "Keyed") return a.kind === b.kind && a.key === b.key;
  return false;
};
