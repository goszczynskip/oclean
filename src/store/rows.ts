import { Effect, Option, Schema } from "effect";
import { StoreError } from "../errors.ts";
import { decoded, JsonText } from "./attempt.ts";
import { type PlannedStep, Step, StepSpec, type StepState } from "../domain/step.ts";
import type { step } from "./schema.ts";

export type StepRow = typeof step.$inferSelect;

export interface StateColumns {
  readonly state: StepState["_tag"];
  readonly approvedAt: number | null;
  readonly discardChanges: number;
  readonly confirmDestructive: number;
  readonly decision: string | null;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly detail: string | null;
  readonly freedBytes: number | null;
  readonly freedBy: string | null;
  readonly blocker: string | null;
}

const encodeSpec = Schema.encodeSync(StepSpec);

export const specColumns = (planned: PlannedStep) => {
  const { _tag, ...fields } = encodeSpec(planned.spec);
  return { kind: _tag, subject: planned.subject, spec: JSON.stringify(fields) };
};

const approvalColumns = (state: StepState) =>
  "approval" in state && state.approval !== null
    ? {
        approvedAt: state.approval.at,
        discardChanges: state.approval.discardChanges ? 1 : 0,
        confirmDestructive: state.approval.confirmDestructive === true ? 1 : 0,
        decision: state.approval.decision,
      }
    : { approvedAt: null, discardChanges: 0, confirmDestructive: 0, decision: null };

const detailOf = (state: StepState): string | null => {
  if (state._tag === "Failed") return state.error;
  if (state._tag === "Held") return state.reason;
  if (state._tag === "Invalidated" || state._tag === "Withdrawn") return state.reason;
  if (state._tag === "Done") return state.outcome.note;
  return null;
};

export const stateColumns = (state: StepState): StateColumns => ({
  state: state._tag,
  ...approvalColumns(state),
  startedAt: "startedAt" in state ? state.startedAt : null,
  finishedAt: "finishedAt" in state ? state.finishedAt : null,
  detail: detailOf(state),
  freedBytes: state._tag === "Done" ? (state.outcome.freed?.bytes ?? null) : null,
  freedBy: state._tag === "Done" ? (state.outcome.freed?._tag ?? null) : null,
  blocker: state._tag === "Held" ? JSON.stringify(state.blocker) : null,
});

// What a Done step freed, as its row keeps it.
const freedOf = (row: StepRow) =>
  row.freedBytes === null || row.freedBy === null
    ? null
    : { _tag: row.freedBy, bytes: row.freedBytes };

const decodeJson = Schema.decodeUnknownOption(JsonText);

// The blocker's JSON, for Schema to check with the rest of the step.
const blockerOf = (row: StepRow): unknown => {
  if (row.blocker === null) return null;
  const text = row.blocker;
  return Option.getOrElse(decodeJson(text), () => text);
};

const approvalOf = (row: StepRow) =>
  row.approvedAt === null
    ? null
    : {
        at: row.approvedAt,
        discardChanges: row.discardChanges === 1,
        confirmDestructive: row.confirmDestructive === 1,
        decision: row.decision,
      };

// The state as the row stores it, for Schema to check.
const stateOf = (row: StepRow): Record<string, unknown> => {
  const approval = approvalOf(row);
  switch (row.state) {
    case "Pending":
    case "Proposed":
      return { _tag: row.state };
    case "Approved":
    case "Verifying":
      return { _tag: row.state, approval };
    case "Executing":
      return { _tag: row.state, approval, startedAt: row.startedAt };
    case "Done":
      return {
        _tag: row.state,
        approval,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        outcome: { freed: freedOf(row), note: row.detail },
      };
    case "Failed":
      return {
        _tag: row.state,
        approval,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        error: row.detail,
      };
    case "Held":
      return { _tag: row.state, approval, reason: row.detail, blocker: blockerOf(row) };
    default:
      return { _tag: row.state, approval, finishedAt: row.finishedAt, reason: row.detail };
  }
};

const decodeStep = Schema.decodeUnknownEffect(Step);

const parseSpec = (row: StepRow) => decoded(JsonText, "read step")(row.spec);

export const stepOf = (row: StepRow): Effect.Effect<Step, StoreError> =>
  parseSpec(row).pipe(
    Effect.flatMap((fields) =>
      decodeStep({
        runId: row.runId,
        no: row.no,
        subject: row.subject,
        spec: { ...(fields as object), _tag: row.kind },
        state: stateOf(row),
      }),
    ),
    Effect.mapError(
      (error) =>
        new StoreError({
          operation: `read step r${row.runId}/s${row.no}`,
          message: error.message,
        }),
    ),
  );

export const decodeSpecSync = Schema.decodeUnknownSync(StepSpec);
