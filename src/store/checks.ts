import {
  confirming,
  decidedOtherwiseStates,
  discarding,
  type Presence,
  shapes,
} from "../domain/machine.ts";
import { MeasureStatus } from "../domain/measure.ts";
import { PhaseId, PhaseStatus } from "../domain/measurePhase.ts";
import { KeyedHoldKind } from "../domain/keepTarget.ts";
import { HoldOrigin, type RunScope } from "../domain/records.ts";
import { decisions, stepCategories, stepKinds } from "../domain/step.ts";
import { freedHows } from "../domain/outcome.ts";

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
const list = (values: ReadonlyArray<string>) =>
  `(${values.map((value) => quote(value)).join(", ")})`;

const isConsent = `kind IN ${list(stepKinds.consent)}`;

const kindsOf = {
  automatic: `kind IN ${list(stepKinds.automatic)}`,
  any: "1",
} as const;

const columns = {
  approvedAt: "approved_at",
  startedAt: "started_at",
  finishedAt: "finished_at",
  detail: "detail",
  freedBytes: "freed_bytes",
  freedBy: "freed_by",
  blocker: "blocker",
} as const;

const presenceRules = {
  absent: (column: string) => `${column} IS NULL`,
  present: (column: string) => `${column} IS NOT NULL`,
  ifConsent: (column: string) => `(${column} IS NOT NULL OR NOT (${isConsent}))`,
  optional: () => "1",
} as const;

const presence = (column: string, rule: Presence): string =>
  typeof rule === "object" ? `${column} IN ${list(rule.oneOf)}` : presenceRules[rule](column);

const stateRule = ([state, shape]: readonly [string, (typeof shapes)[keyof typeof shapes]]) => {
  const parts = [
    `state = ${quote(state)}`,
    kindsOf[shape.kinds],
    presence(columns.approvedAt, shape.approvedAt),
    presence(columns.startedAt, shape.startedAt),
    presence(columns.finishedAt, shape.finishedAt),
    presence(columns.detail, shape.detail),
    presence(columns.freedBytes, shape.freedBytes),
    presence(columns.freedBy, shape.freedBytes),
    presence(columns.blocker, shape.blocker),
  ];
  return `(${parts.join(" AND ")})`;
};

// Each state's columns, as one rule per state.
export const stateShapeCheck = Object.entries(shapes)
  .map((entry) => stateRule(entry))
  .join(" OR ");

export const kindCheck = `kind IN ${list(Object.values(stepKinds).flat())}`;

// What a step freed and how it knows: both or neither.
export const freedBytesCheck =
  "(freed_bytes IS NULL OR freed_bytes >= 0) AND (freed_by IS NULL) = (freed_bytes IS NULL)" +
  ` AND (freed_by IS NULL OR freed_by IN ${list(freedHows)})`;

// A blocker is kept as its JSON (domain/blocker.ts), decoded when read.
export const blockerCheck = "blocker IS NULL OR json_valid(blocker)";

// A decision is recorded with every approval, and only one for the Trash ever
// runs: a step decided otherwise stays in the states the machine says
// (machine.ts `decidedOtherwiseStates`): it leaves the run withdrawn, or a
// newer run invalidates it.
export const decisionCheck =
  `(decision IS NULL) = (approved_at IS NULL) AND (decision IS NULL OR decision IN ${list(decisions)})` +
  ` AND (decision IS NULL OR decision = 'Trash' OR state IN ${list(decidedOtherwiseStates)})`;

// A keyed hold is stored under its kind (Branch, Caches, ...), the others under
// their tag.
const holdKinds: ReadonlyArray<string> = ["Repo", "App", ...KeyedHoldKind.literals];
export const holdKindCheck = `kind IN ${list(holdKinds)}`;
export const holdOriginCheck = `origin IN ${list(HoldOrigin.literals)}`;

// Only a worktree removal (the repos driver's action) decided for the Trash can discard uncommitted changes. `IS`: a spec that
// names no kind is no worktree removal (`=` would be NULL, which a CHECK lets
// through).
const discardable =
  `kind IN ${list(discarding.kinds)}` +
  ` AND json_extract(spec, '$.kind') IS ${quote(discarding.action)}`;
// Only a Destructive driver step (machine.ts `confirming`, domain/safety.ts)
// decided for the Trash is confirmed as removing something for good.
// An External one is Destructive unless its facts name a merged pull request;
// any other is when its driver says Lost, wherever it goes.
const external = `json_extract(spec, '$.risk') IN ${list(confirming.risks)}`;
const merged = `json_extract(spec, ${quote(confirming.kept.path)}) IS ${quote(confirming.kept.state)}`;
const destructiveSpec =
  `kind IN ${list(confirming.kinds)}` +
  ` AND json_extract(spec, '$.effect._tag') NOT IN ${list(confirming.runsNothing)}` +
  ` AND ((${external} AND NOT (${merged}))` +
  ` OR (NOT (${external}) AND json_extract(spec, '$.regenerates') IN ${list(confirming.regenerates)}))`;
export const confirmCheck = `confirm_destructive = 0 OR (confirm_destructive = 1 AND decision = 'Trash' AND ${destructiveSpec})`;

export const discardCheck = `discard_changes = 0 OR (discard_changes = 1 AND decision = 'Trash' AND (${discardable}))`;

// A run over everything has no path; one limited to a project or a worktree
// has one.
const pathScopes: ReadonlyArray<RunScope["_tag"]> = ["Project", "Worktree"];
export const runScopeCheck =
  "(scope_kind = 'All' AND scope IS NULL)" +
  ` OR (scope_kind IN ${list(pathScopes)} AND scope IS NOT NULL)`;

export const measureCategoryCheck = `category IN ${list(stepCategories)}`;
export const measureStatusCheck = `status IN ${list(MeasureStatus.literals)}`;
export const measurePhaseCheck = `phase IN ${list(PhaseId.literals)}`;
export const measurePhaseStatusCheck = `status IN ${list(PhaseStatus.literals)}`;
