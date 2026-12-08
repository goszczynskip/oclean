import { Match } from "effect";
import type { ConfigChange, Decision, RunView, StepView } from "../rpc.ts";
import { human as humanBytes } from "./words.ts";

export interface Group {
  readonly kind: string;
  readonly title: string;
  readonly steps: ReadonlyArray<StepView>;
  readonly frees: number;
}

const KINDS: ReadonlyArray<{ readonly kind: string; readonly title: string }> = [
  { kind: "TrashRepo", title: "Idle repositories, not archived" },
  { kind: "TrashOriginal", title: "Idle repositories, already archived" },
  { kind: "RemoveWorktree", title: "Idle worktrees" },
  { kind: "TrashApp", title: "Apps not opened for a long time" },
];

export const isWaiting = (step: StepView) => step.state === "Proposed" || step.state === "Approved";

// A newer run of the same scope took over: the CLI invalidated the step with
// "superseded by rN" (src/domain/runStatus.ts) before it was acted on.
const SUPERSEDED_BY = "superseded by ";

export const isSuperseded = (step: StepView) =>
  step.state === "Invalidated" && step.error?.startsWith(SUPERSEDED_BY) === true;

// One line for the steps a newer run took over, instead of one per step.
export const supersededLine = (run: RunView): string | null => {
  const steps = run.steps.filter((step) => isSuperseded(step));
  const newer = steps[0]?.error?.slice(SUPERSEDED_BY.length);
  if (newer === undefined) return null;
  const count = steps.length === 1 ? "1 waiting step was" : `${steps.length} waiting steps were`;
  return `Superseded by ${newer}: ${count} not acted on; decide in the newer run.`;
};

// A worktree removal that would lose uncommitted changes: decided one by one.
export const losesChanges = (step: StepView) => step.kind === "RemoveWorktree" && step.dirty;

export const waitingGroups = (run: RunView): ReadonlyArray<Group> =>
  KINDS.map((entry) => {
    const steps = run.steps.filter((step) => step.kind === entry.kind && isWaiting(step));
    return {
      kind: entry.kind,
      title: entry.title,
      steps,
      frees: steps.reduce((sum, step) => sum + step.frees, 0),
    };
  }).filter((group) => group.steps.length > 0);

export const badges = (step: StepView): ReadonlyArray<string> =>
  step.dirty ? ["uncommitted changes"] : [];

const DECIDED: Record<string, string> = {
  Done: "done",
  Failed: "failed",
  Withdrawn: "kept",
  Invalidated: "skipped (changed since)",
};

// The consent steps already decided, counted: "3 done · 2 kept".
export const decidedLine = (run: RunView) => {
  const counts = new Map<string, number>();
  for (const step of run.steps) {
    const word = step.consent && !isSuperseded(step) ? DECIDED[step.state] : undefined;
    if (word !== undefined) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts.entries()].map(([word, count]) => `${count} ${word}`).join(" · ");
};

export const failedSteps = (run: RunView) =>
  run.steps.filter(
    (step) =>
      step.consent && step.error !== null && step.state !== "Withdrawn" && !isSuperseded(step),
  );

// What done steps said they did, one line each: what was freed and a note.
export const outcomeLines = (run: RunView) =>
  run.steps.flatMap((step) => {
    if (step.outcome === null) return [];
    const { freedBytes, note } = step.outcome;
    const said = [
      ...(freedBytes === null ? [] : [`freed ${humanBytes(freedBytes)}`]),
      ...(note === null ? [] : [note]),
    ];
    return [`${shortPath(step.subject)}: ${said.join(" · ")}`];
  });

export interface Selection {
  readonly steps: ReadonlyArray<StepView>;
  readonly frees: number;
  // Worktrees whose removal would lose uncommitted changes.
  readonly losing: number;
}

// The waiting steps the owner selected.
export const selectionOf = (run: RunView, selected: ReadonlySet<string>): Selection => {
  const steps = run.steps.filter((step) => isWaiting(step) && selected.has(step.ref));
  return {
    steps,
    frees: steps.reduce((sum, step) => sum + step.frees, 0),
    losing: steps.filter((step) => losesChanges(step)).length,
  };
};

const DECISION_LABELS: Record<Decision, string> = {
  Trash: "Trash",
  Keep30: "Keep 30 days",
  Keep90: "Keep 90 days",
  KeepForever: "Keep for good",
  Later: "Later",
};

// A step's recorded decision, as its row shows it.
export const decisionLabel = (step: StepView): string | null => {
  if (step.decision === null) return null;
  if (step.decision === "Trash" && step.kind === "RemoveWorktree") return "Remove";
  return DECISION_LABELS[step.decision];
};

const decidedAs = (steps: ReadonlyArray<StepView>, decisions: ReadonlyArray<Decision>) =>
  steps.filter((step) => step.decision !== null && decisions.includes(step.decision));

// What continuing the run does with the decided steps, for its button; empty
// when nothing is decided. Undecided steps keep waiting.
export const continueLabel = (run: RunView): string => {
  const waiting = run.steps.filter((step) => isWaiting(step));
  const trash = decidedAs(waiting, ["Trash"]);
  const removes = trash.filter((step) => step.kind === "RemoveWorktree").length;
  const parts = [
    ...(trash.length - removes > 0 ? [`move ${trash.length - removes} to the Trash`] : []),
    ...(removes > 0 ? [`remove ${removes} worktree${removes === 1 ? "" : "s"}`] : []),
    ...(decidedAs(waiting, ["Keep30", "Keep90", "KeepForever"]).length > 0
      ? [`keep ${decidedAs(waiting, ["Keep30", "Keep90", "KeepForever"]).length}`]
      : []),
    ...(decidedAs(waiting, ["Later"]).length > 0
      ? [`put off ${decidedAs(waiting, ["Later"]).length}`]
      : []),
  ];
  return parts.length === 0 ? "" : `Continue: ${parts.join(", ")}`;
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

// What a decision did, by comparing the run before and after it.
export const outcome = (before: RunView, after: RunView | null): string => {
  if (after === null) return "";
  const was = new Map(before.steps.map((step) => [step.ref, step.state]));
  const decidedBefore = new Map(before.steps.map((step) => [step.ref, step.decision]));
  const withdrawnAs = (decision: Decision | null) =>
    changed.filter(
      (step) => step.state === "Withdrawn" && decidedBefore.get(step.ref) === decision,
    );
  const changed = after.steps.filter((step) => was.get(step.ref) !== step.state);
  const count = (state: string, kind?: string) =>
    changed.filter((step) => step.state === state && (kind === undefined || step.kind === kind));
  const done = count("Done");
  const parts = [
    ...(done.length > 0
      ? [
          `freed ${humanBytes(done.reduce((sum, step) => sum + step.frees, 0))}: ` +
            `${plural(done.filter((step) => step.kind !== "RemoveWorktree").length, "repository", "repositories")} in the Trash, ` +
            `${plural(count("Done", "RemoveWorktree").length, "worktree", "worktrees")} removed`,
        ]
      : []),
    ...(count("Withdrawn").length - withdrawnAs("Later").length > 0
      ? [`${count("Withdrawn").length - withdrawnAs("Later").length} kept`]
      : []),
    ...(withdrawnAs("Later").length > 0
      ? [`${withdrawnAs("Later").length} put off to the next run`]
      : []),
    ...(count("Failed").length > 0 ? [`${count("Failed").length} failed`] : []),
  ];
  return parts.length === 0 ? "Nothing changed." : `Done: ${parts.join("; ")}.`;
};

// The run as it will be once the CLI recorded `decision` for the steps `refs`
// names, so the rows show it before the CLI answers. Null takes one back.
export const withDecision = (
  run: RunView,
  refs: ReadonlySet<string>,
  decision: Decision | null,
): RunView => ({
  ...run,
  steps: run.steps.map((step) =>
    refs.has(step.ref) && isWaiting(step)
      ? { ...step, decision, state: decision === null ? "Proposed" : "Approved" }
      : step,
  ),
});

// A path as the owner reads it: the home folder as ~.
export const shortPath = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");

const listText = (added: ReadonlyArray<string>, removed: ReadonlyArray<string>) =>
  [...added.map((entry) => `+${entry}`), ...removed.map((entry) => `-${entry}`)].join(", ");

// One change to config.json as a line: `repos.archive_days: 90 → 60`,
// `apps.keep: +com.figma.Desktop`.
export const formatConfigChange = (change: ConfigChange): string =>
  Match.valueTags(change, {
    ThresholdChanged: ({ field, from, to }) => `${field}: ${from} → ${to}`,
    PathChanged: ({ field, from, to }) => `${field}: ${from ?? "(default)"} → ${to ?? "(default)"}`,
    ListChanged: ({ field, added, removed }) => `${field}: ${listText(added, removed)}`,
    SwitchChanged: ({ field, from, to }) =>
      `${field}: ${from ? "on" : "off"} → ${to ? "on" : "off"}`,
    OwnershipChanged: ({ path, from, to }) =>
      `ownership ${path}: ${from ?? "undecided"} → ${to ?? "undecided"}`,
  });

// The run's config changed since it was planned, while it waits for consent:
// its steps follow the config in force now.
export const showsConfigDiff = (run: RunView) =>
  run.configDiff.length > 0 && run.status === "AwaitingConsent";
