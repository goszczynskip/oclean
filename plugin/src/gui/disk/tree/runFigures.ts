import {
  freedBy,
  isEnded,
  type Phase,
  phasedSteps,
  type ProgressRun,
  reasonOf,
} from "../progressModel.ts";
import { leavesOf, type TreeNode } from "./types.ts";

export interface StepAt {
  readonly phase: Phase;
  readonly freed: number;
  readonly frees: number;
  // Why it failed or was skipped.
  readonly why: string | null;
}

export type RunSteps = ReadonlyMap<string, StepAt>;

export const NO_STEPS: RunSteps = new Map();

const ENDED_BADLY: ReadonlySet<Phase> = new Set(["Failed", "Skipped", "Blocked"]);

// The cleaning's steps by the action each runs.
export const stepsByAction = (run: ProgressRun, selected: ReadonlySet<string>): RunSteps =>
  new Map(
    phasedSteps(run, selected).flatMap(({ step, phase }) => {
      const action = step.action;
      const at: StepAt = {
        phase,
        freed: phase === "Done" ? freedBy(step) : 0,
        frees: step.frees,
        why: ENDED_BADLY.has(phase) ? reasonOf(step) : null,
      };
      return [[action, at] as const];
    }),
  );

export interface RunFigure {
  readonly freed: number;
  // What was selected of it for this cleaning.
  readonly total: number;
  readonly finished: boolean;
  readonly failed: number;
  readonly skipped: number;
  // Something in it is being verified or removed now.
  readonly active: boolean;
  // Why its steps failed or were skipped, each reason once, in the order met: a row shows them
  // while its own rows are folded (owner report 2026-12-05: Endel's leftovers skipped, no why).
  readonly whys: ReadonlyArray<string>;
}

// What a row freed of what was selected in it; null when nothing of it is in
// the cleaning.
export const runFigureOf = (steps: RunSteps, node: TreeNode): RunFigure | null =>
  runFigureIn(steps, [node]);

// The same, of several rows together (a category's owners).
export const runFigureIn = (steps: RunSteps, nodes: ReadonlyArray<TreeNode>): RunFigure | null => {
  const mine = nodes
    .flatMap((node) => leavesOf(node))
    .flatMap((leaf) => {
      const at = steps.get(leaf.id);
      return at === undefined ? [] : [at];
    });
  if (mine.length === 0) return null;
  return {
    freed: mine.reduce((sum, at) => sum + at.freed, 0),
    total: mine.reduce((sum, at) => sum + at.frees, 0),
    finished: mine.every((at) => isEnded(at.phase)),
    failed: mine.filter((at) => at.phase === "Failed").length,
    skipped: mine.filter((at) => at.phase === "Skipped" || at.phase === "Blocked").length,
    active: mine.some((at) => at.phase === "Verifying" || at.phase === "Removing"),
    whys: [...new Set(mine.flatMap((at) => (at.why === null ? [] : [at.why])))],
  };
};

const PHASE_WORDS: Record<Phase, string> = {
  Waiting: "waiting",
  Verifying: "verifying…",
  Removing: "removing…",
  Done: "freed",
  Failed: "failed",
  Skipped: "skipped",
  Blocked: "blocked",
};

export const phaseWords = (phase: Phase) => PHASE_WORDS[phase];

// What a folded row says of its steps that failed or were skipped: the first reason, and how
// many more; null when none.
export const whyWords = (figure: RunFigure | null): string | null => {
  const [first, ...rest] = figure?.whys ?? [];
  if (first === undefined) return null;
  return rest.length === 0 ? first : `${first} (and ${rest.length} more)`;
};
