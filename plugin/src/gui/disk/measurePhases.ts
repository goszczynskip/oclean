// Phases run side by side, so several may be running at once. The survey is one phase ("Owners")
// or one per driver (`survey:<driver>` or `survey/<driver>`) under one "Owners" row.
import type { MeasureJobState, MeasureView, PhaseView } from "../../rpc.ts";
import { elapsed } from "../measureModel.ts";
import { combinedState, type StepperItem } from "../ui/stepperModel.ts";

// The CLI's phases in the order it lists them (src/workflows/measurePhases.ts).
export const STATIC_PHASES: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: "volume", label: "Disk" },
  { id: "survey", label: "Owners" },
];

// How long each phase took in the newest measurement, by id.
export type Expected = ReadonlyMap<string, number>;

export const expectedOf = (view: MeasureView | null | undefined): Expected =>
  new Map((view?.lastPhases ?? []).map((phase) => [phase.id, phase.durationMs] as const));

// "0.4 s", "12 s", "1:05".
export const tookText = (ms: number) => {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  return elapsed(ms);
};

const doneDetail = (durationMs: number, summary: string | null) =>
  summary === null ? tookText(durationMs) : `${summary} · ${tookText(durationMs)}`;

// "0:12 / ~0:40": how long it has run, and what it took last time, if known.
const runningDetail = (ranMs: number, expectedMs: number | undefined) =>
  expectedMs === undefined ? elapsed(ranMs) : `${elapsed(ranMs)} / ~${elapsed(expectedMs)}`;

const phaseItem = (phase: PhaseView, now: number, expected: Expected): StepperItem => {
  const { state } = phase;
  const base = { id: phase.id, label: phase.label, children: [] };
  if (state._tag === "Pending") return { ...base, state: "Pending", detail: null };
  if (state._tag === "Running") {
    const detail = runningDetail(now - state.since, expected.get(phase.id));
    return { ...base, state: "Running", detail };
  }
  if (state._tag === "Done") {
    return { ...base, state: "Done", detail: doneDetail(state.durationMs, state.summary) };
  }
  if (state._tag === "Failed") return { ...base, state: "Failed", detail: state.message };
  return { ...base, state: "Skipped", detail: state.reason };
};

export const pendingPhases = (): ReadonlyArray<StepperItem> =>
  STATIC_PHASES.map((phase) => ({
    id: phase.id,
    label: phase.label,
    state: "Pending",
    detail: null,
    children: [],
  }));

export const SURVEY = "survey";

const SURVEY_PART = /^survey[:/](.+)$/;

const surveyLabel = STATIC_PHASES.find((phase) => phase.id === SURVEY)?.label ?? "Owners";

const finishedCount = (items: ReadonlyArray<StepperItem>) =>
  `${items.filter((item) => item.state !== "Pending" && item.state !== "Running").length} of ${items.length} drivers`;

// The survey's row: the phase itself if the CLI lists it, else one made of
// its drivers' phases; their phases are its children either way.
const surveyRow = (
  own: StepperItem | undefined,
  parts: ReadonlyArray<StepperItem>,
): StepperItem => {
  if (own !== undefined) return { ...own, children: parts };
  return {
    id: SURVEY,
    label: surveyLabel,
    state: combinedState(parts.map((part) => part.state)),
    detail: finishedCount(parts),
    children: parts,
  };
};

// Per-driver survey phases folded into one row, where the first of them was.
const foldSurvey = (items: ReadonlyArray<StepperItem>): ReadonlyArray<StepperItem> => {
  const parts = items.filter((item) => SURVEY_PART.test(item.id));
  if (parts.length === 0) return items;
  const own = items.find((item) => item.id === SURVEY);
  const row = surveyRow(own, parts);
  const at = items.findIndex((item) => item.id === SURVEY || SURVEY_PART.test(item.id));
  const rest = items.filter((item) => item.id !== SURVEY && !SURVEY_PART.test(item.id));
  return [...rest.slice(0, at), row, ...rest.slice(at)];
};

// The phases of the job; the CLI's list, pending, while it has none.
export const phaseItems = (
  job: MeasureJobState,
  now: number,
  expected: Expected = new Map(),
): ReadonlyArray<StepperItem> => {
  if (job._tag === "Idle" || job.phases.length === 0) return pendingPhases();
  return foldSurvey(job.phases.map((phase) => phaseItem(phase, now, expected)));
};
