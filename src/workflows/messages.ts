// The session's agent reads these too, so they name steps and commands the way the CLI does.
import { type EpochSeconds, type RunId, runRef, stepRef } from "../domain/primitives.ts";
import type { RunScope } from "../domain/records.ts";
import { needsConsent, type PlannedStep, type Step } from "../domain/step.ts";
import { human } from "../text/bytes.ts";
import { describeSpec, freedBy, short } from "../text/describe.ts";
import { awaitingConsent, type RunView } from "./views.ts";

const freed = (steps: ReadonlyArray<Step>) =>
  steps
    .filter((step) => step.state._tag === "Done")
    .reduce((sum, step) => sum + freedBy(step.spec), 0);

export const summaryLine = (view: RunView) => {
  const waiting = awaitingConsent(view.steps).length;
  const parts = [`${runRef(view.run.id)}: freed ${human(freed(view.steps))}`];
  if (waiting > 0) parts.push(`${waiting} steps await consent`);
  return parts.join(" · ");
};

// The scope in words: "" for everything, " for the project ~/x" otherwise.
export const scopeWords = (scope: RunScope) => {
  if (scope._tag === "All") return "";
  return ` for the ${scope._tag === "Project" ? "project" : "worktree"} ${short(scope.path)}`;
};

export const startedMessage = (scope: RunScope) =>
  `Cleanup started${scopeWords(scope)}. ` +
  "Looking at your repositories; this takes a minute or two.";

// A run as the owner names it: by when it started.
export const sessionTitle = (at: EpochSeconds) =>
  `Mac cleanup · ${new Date(at * 1000).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })}`;

export const plannedMessage = (planned: ReadonlyArray<PlannedStep>) => {
  const waiting = planned.filter((step) => needsConsent(step.spec)).length;
  return (
    `Planned ${planned.length} steps. ${planned.length - waiting} run on their own now ` +
    `(rebuildable folders, git gc, archives); ${waiting} will wait for your consent.`
  );
};

const stepLine = (step: Step) =>
  `- ${stepRef(step.no)} ${short(step.subject)}: ${describeSpec(step.spec)}`;

const failedLines = (view: RunView) => {
  const failed = view.steps.filter((step) => step.state._tag === "Failed");
  return failed.length === 0
    ? []
    : [
        `${failed.length} steps failed: \`cleanup report --run ${runRef(view.run.id)}\` says why.`,
        "",
      ];
};

export const reportMessage = (view: RunView) => {
  const waiting = awaitingConsent(view.steps);
  const done = view.steps.filter((step) => step.state._tag === "Done").length;
  const lines = [
    `Finished what it does on its own: ${done} steps, ${human(freed(view.steps))} freed.`,
    "",
    ...failedLines(view),
  ];
  if (waiting.length > 0) {
    const frees = waiting.reduce((sum, step) => sum + freedBy(step.spec), 0);
    lines.push(
      `${waiting.length} steps wait for a decision (${human(frees)}).`,
      `Show them to me now with the review block, \`\`\`mac-cleanup {"view": "run", "run": "${runRef(view.run.id)}"}\`\`\`, ` +
        "after one or two sentences on what is there. Decide nothing yourself.",
      "",
      ...waiting.map((step) => stepLine(step)),
      "",
    );
  }
  return lines.join("\n").trim();
};

// To an older run's session, once a newer run of its scope took over.
export const supersededMessage = (older: RunId, newer: RunId, waiting: number) =>
  `${runRef(older)} was superseded by ${runRef(newer)}: its ${waiting} waiting steps ` +
  "were not acted on, and decisions recorded on them were dropped. " +
  `${runRef(newer)} proposes again whatever is still there; decide in its session.`;

// After the owner's approvals: what happened to each step they approved.
export const decidedMessage = (view: RunView, approved: ReadonlyArray<Step["no"]>) => {
  const steps = view.steps.filter((step) => approved.includes(step.no));
  const lines = steps.map(
    (step) =>
      `- ${stepRef(step.no)} ${short(step.subject)}: ${step.state._tag === "Done" ? "done" : step.state._tag}`,
  );
  const left = awaitingConsent(view.steps).length;
  return [
    `Approved ${steps.length} steps; ${human(freed(steps))} freed.`,
    ...lines,
    left > 0 ? `${left} still wait for your consent.` : "Nothing else waits for your consent.",
  ].join("\n");
};
