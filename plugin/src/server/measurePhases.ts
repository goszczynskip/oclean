import type { MeasureEvent } from "../../../src/domain/measurePhase.ts";
import type { PhaseState, PhaseView } from "../rpc.ts";

const initial = (skipped: string | null): PhaseState =>
  skipped === null ? { _tag: "Pending" } : { _tag: "Skipped", reason: skipped };

const ended = (event: Extract<MeasureEvent, { _tag: "Finished" }>): PhaseState => {
  if (event.status === "Done") {
    return { _tag: "Done", durationMs: event.durationMs, summary: event.summary };
  }
  if (event.status === "Failed") return { _tag: "Failed", message: event.summary ?? "failed" };
  return { _tag: "Skipped", reason: event.summary ?? "skipped" };
};

const withState = (phases: ReadonlyArray<PhaseView>, id: string, state: PhaseState) =>
  phases.map((phase) => (phase.id === id ? { ...phase, state } : phase));

export const applyEvent = (
  phases: ReadonlyArray<PhaseView>,
  event: MeasureEvent,
): ReadonlyArray<PhaseView> => {
  if (event._tag === "Plan") {
    return event.phases.map(({ id, label, tool, skipped }) => ({
      id,
      label,
      tool,
      state: initial(skipped),
    }));
  }
  if (event._tag === "Started") {
    return withState(phases, event.id, { _tag: "Running", since: event.at });
  }
  return withState(phases, event.id, ended(event));
};
