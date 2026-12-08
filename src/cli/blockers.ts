import { Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import type { Ask } from "../domain/ask.ts";
import { MeasureSnapshotId, RunRef, runIdOf } from "../domain/primitives.ts";
import { type Answered, answerAsk } from "../workflows/asks.ts";
import { preflight, type Preflight } from "../workflows/blockers.ts";
import { answeredJson, preflightJson } from "./json.ts";
import { live } from "./layers.ts";
import { runAndPrint, selectionFlag } from "./shared.ts";

const SnapshotArg = Schema.FiniteFromString.pipe(Schema.decodeTo(MeasureSnapshotId));

const askLine = (ask: Ask) =>
  `${ask.id}: ${ask.title} (${ask.steps.length}) — ${ask.options
    .map((one) => `${one.id}: ${one.label}`)
    .join(", ")}`;

const withheldLine = (held: Preflight["withheld"][number]) =>
  `left out: ${held.actions.join(", ")} — ${held.reason}`;

const renderPreflight = (view: Preflight) => {
  if (view.refusal !== null) return `No run can start: ${view.refusal}`;
  const lines = [...view.withheld.map(withheldLine), ...view.asks.map(askLine)];
  return lines.length === 0 ? "Nothing is in the way." : lines.join("\n");
};

const renderAnswered = (view: Answered) => view.message;

export const preflightCommand = Command.make(
  "preflight",
  {
    fromMeasure: Flag.String("from-measure").pipe(
      Flag.withSchema(SnapshotArg),
      Flag.withDescription("The measurement the actions were chosen in"),
    ),
    select: Flag.String("select").pipe(
      Flag.atLeast(0),
      Flag.withDescription("An action of the measurement to clean, by id"),
    ),
    selection: selectionFlag,
  },
  ({ fromMeasure, select, selection }) =>
    runAndPrint(
      preflight(fromMeasure, [...select, ...selection.flat()]),
      { text: renderPreflight, json: preflightJson },
      live({ sync: false }),
    ),
).pipe(
  Command.withDescription(
    "What the chosen actions would ask before they act (an app open, a simulator booted); changes nothing",
  ),
);

export const answerCommand = Command.make(
  "answer",
  {
    run: Flag.optional(Flag.String("run").pipe(Flag.withSchema(RunRef))).pipe(
      Flag.withDescription("The run that asks; none for a preflight's ask"),
    ),
    ask: Flag.String("ask").pipe(Flag.withDescription("The ask's id")),
    option: Flag.String("option").pipe(Flag.withDescription("The option chosen, by id")),
  },
  ({ run, ask, option }) =>
    runAndPrint(
      answerAsk({ run: Option.isSome(run) ? runIdOf(run.value) : null, ask, option }),
      {
        text: renderAnswered,
        json: answeredJson,
      },
      live({ changes: "answer" }),
    ),
).pipe(
  Command.withDescription(
    "Answer a run's ask: resolve what is in the way, try again, skip, confirm or choose; the run goes on",
  ),
);
