// A run and its steps as the plugin's server part sends them to the window:
// one step that frees a GB, waiting in `state`, and a run "r7" of the steps.
import type { ProgressRun, ProgressStep } from "../../plugin/src/gui/disk/progressModel.ts";
import type { RunView, StepView } from "../../plugin/src/rpc.ts";
import { GB } from "../../src/text/bytes.ts";

// A state's phase, as the server part says it (src/domain/runProgress.ts).
const PHASES: Record<StepView["state"], StepView["phase"]> = {
  Pending: "Waiting",
  Proposed: "Waiting",
  Approved: "Waiting",
  Held: "Waiting",
  Verifying: "Verifying",
  Executing: "Removing",
  Done: "Done",
  Failed: "Failed",
  Invalidated: "Skipped",
  Withdrawn: "Skipped",
};

export const stepView = (
  ref: string,
  state: StepView["state"],
  extra: Partial<ProgressStep> = {},
): ProgressStep => ({
  ref,
  subject: `/w/${ref}`,
  kind: "DriverAction",
  category: "DevTools",
  state,
  consent: false,
  description: ref,
  frees: GB,
  lastActivity: null,
  dirty: false,
  bundleId: null,
  error: null,
  decision: null,
  outcome: null,
  action: `devToolData/tool/ClearCache/${ref}`,
  mode: "Default",
  alternativeOf: null,
  preselect: false,
  details: null,
  risk: "Low",
  owner: "tool",
  phase: PHASES[state],
  ask: null,
  driver: "devToolData",
  driverLabel: "Developer tool data",
  freed: null,
  freedHow: null,
  detail: null,
  blocker: null,
  safety: "Safe",
  node: null,
  due: true,
  machine: null,
  ...extra,
});

// The totals of the steps, as the server part counts them
// (src/domain/runProgress.ts): what the done ones freed, and each phase.
const totalsOf = (steps: ReadonlyArray<ProgressStep>): RunView["totals"] => {
  const count = (phase: ProgressStep["phase"]) =>
    steps.filter((step) => step.phase === phase).length;
  return {
    freed: steps.reduce((sum, step) => sum + (step.phase === "Done" ? (step.freed ?? 0) : 0), 0),
    done: count("Done"),
    skipped: count("Skipped"),
    failed: count("Failed"),
    waiting: steps.length - count("Done") - count("Skipped") - count("Failed"),
  };
};

// A run as the server part sends it, with its progress (totals counted from
// the steps, no group acting, not paused, nothing asked) unless a test gives it.
export const runView = (
  steps: ReadonlyArray<ProgressStep>,
  status: RunView["status"] = "Running",
  extra: Partial<ProgressRun> = {},
): ProgressRun => ({
  ref: "r7",
  scope: { _tag: "All" },
  session: null,
  status,
  createdAt: 1_000_000,
  steps,
  configRevisionId: null,
  latestConfigRevisionId: null,
  configDiff: [],
  scanRoots: [],
  inTrash: { items: 0, bytes: 0 },
  totals: totalsOf(steps),
  groups: [],
  asks: [],
  acting: false,
  paused: false,
  resumable: false,
  ...extra,
});
