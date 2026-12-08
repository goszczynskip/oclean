// Each tool is one CLI call, so the agent needs neither the CLI's flags nor its JSON.
import { basename } from "node:path";
import { type Plugin, Tool } from "@opencode/plugin/effect";
import { Effect, Schema } from "effect";
import { decisionOf, DecisionWord } from "../../../src/contract/commandLine.ts";
import { tilde } from "../../../src/domain/paths.ts";
import { type CliOptions, homeOf } from "../cli.ts";
import type { RunView, StepView } from "../rpc.ts";
import { decide, type DecideRequest, latestOrNamed } from "./decisions.ts";
import { prTool } from "./prCommands.ts";
import { status } from "./runs.ts";

const RunInput = Schema.Struct({
  run: Schema.optionalKey(
    Schema.String.annotate({
      description: "The run, e.g. r3. Omit it in a run's session, or for the newest run.",
    }),
  ),
});

const DecideInput = Schema.Struct({
  ...RunInput.fields,
  steps: Schema.NonEmptyArray(Schema.String).annotate({
    description: "Steps by ref (s5), path, or part of the folder's name (epic-react).",
  }),
  // The CLI's words, or clear: no decision.
  decision: Schema.Literals([...DecisionWord.literals, "clear"]),
  discardChanges: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Only when the owner agreed to lose a worktree's uncommitted changes.",
    }),
  ),
  confirmDestructive: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "With trash: the owner confirmed, for each of these Destructive steps, losing what it loses for good. Never on your own.",
    }),
  ),
});

const fail = (error: { readonly message: string }) => new Tool.Error({ message: error.message });

const isWaiting = (step: StepView) => step.state === "Proposed" || step.state === "Approved";

const stepLine = (step: StepView, home: string) =>
  `${step.ref} ${tilde(step.subject, home)}: ${step.description} → ${step.decision ?? "undecided"}`;

const runText = (view: RunView, home: string) => {
  const waiting = view.steps.filter((step) => isWaiting(step));
  const decided = waiting.filter((step) => step.decision !== null).length;
  return [
    `Run ${view.ref}: ${view.status}; ${waiting.length} wait, ${decided} decided.`,
    ...waiting.map((step) => stepLine(step, home)),
  ].join("\n");
};

// The run a call is about: the one it names, else this session's, else the newest.
const runOf = (options: CliOptions, named: string | undefined, session: string) =>
  Effect.gen(function* () {
    if (named !== undefined) return named;
    const now = yield* status(options);
    return now?.sessions[session] ?? now?.latest?.ref ?? null;
  });

const viewOf = (options: CliOptions, named: string | undefined, session: string) =>
  Effect.gen(function* () {
    const run = yield* runOf(options, named, session);
    const view = run === null ? null : yield* latestOrNamed(options, run);
    if (view === null) return yield* new Tool.Error({ message: "There are no runs yet." });
    return view;
  });

const comparable = (text: string) => text.toLowerCase().replaceAll(/[^a-z0-9]/g, "");

const matches = (step: StepView, wanted: string, home: string) => {
  const text = wanted.trim();
  if (text === step.ref || text === step.subject || text === tilde(step.subject, home)) return true;
  const part = comparable(text);
  return part !== "" && comparable(basename(step.subject)).includes(part);
};

const resolveSteps = (view: RunView, wanted: ReadonlyArray<string>, home: string) =>
  Effect.gen(function* () {
    const waiting = view.steps.filter((step) => isWaiting(step));
    const unknown = wanted.filter((text) => !waiting.some((step) => matches(step, text, home)));
    if (unknown.length > 0) {
      return yield* new Tool.Error({
        message: `No waiting step matches ${unknown.join(", ")}.\n${runText(view, home)}`,
      });
    }
    return waiting.filter((step) => wanted.some((text) => matches(step, text, home)));
  });

// What the decide tool asks the CLI to record, without acting.
export const decideRequest = (view: RunView, input: typeof DecideInput.Type, home: string) =>
  Effect.gen(function* () {
    const steps = yield* resolveSteps(view, input.steps, home);
    const confirming = input.confirmDestructive === true;
    if (confirming && input.decision !== "trash") {
      return yield* new Tool.Error({ message: "confirmDestructive goes with trash only." });
    }
    const decision = input.decision === "clear" ? null : decisionOf(input.decision);
    const request: DecideRequest = {
      run: view.ref,
      decisions: steps.map((step) => ({ step: step.ref, decision })),
      discardChanges: input.discardChanges === true,
      hold: true,
      ...(confirming ? { confirmDestructive: steps.map((step) => step.ref) } : {}),
    };
    return request;
  });

const stepsTool = (options: CliOptions) => ({
  name: "steps",
  description:
    "List a Mac cleanup run's waiting steps with their recorded decisions. Name steps to the owner by path, not ref.",
  input: RunInput,
  options: { namespace: "cleanup" },
  execute: (input: typeof RunInput.Type, context: Tool.Context) =>
    viewOf(options, input.run, context.sessionID).pipe(
      Effect.map((view) => ({ content: runText(view, homeOf(options)) })),
      Effect.mapError((error) => (error instanceof Tool.Error ? error : fail(error))),
    ),
});

const decideTool = (options: CliOptions) => ({
  name: "decide",
  description:
    "Record the owner's decision for steps of a Mac cleanup run, exactly as they said it: trash (remove, for a worktree), keep-30, keep-90, keep-forever, later (the next run proposes it again) or clear (no decision). A Destructive step goes only with confirmDestructive, which the owner gave for it. Records only; nothing moves until the run continues. The review block follows on its own.",
  input: DecideInput,
  options: { namespace: "cleanup" },
  execute: (input: typeof DecideInput.Type, context: Tool.Context) =>
    Effect.gen(function* () {
      const view = yield* viewOf(options, input.run, context.sessionID);
      const request = yield* decideRequest(view, input, homeOf(options));
      const after = yield* decide(options, request);
      return {
        content: `Recorded ${input.decision} for ${request.decisions.length} steps.\n${runText(after, homeOf(options))}`,
      };
    }).pipe(Effect.mapError((error) => (error instanceof Tool.Error ? error : fail(error)))),
});

const continueTool = (options: CliOptions) => ({
  name: "continue",
  description:
    "Continue a Mac cleanup run: trash, keep or put off the decided steps; undecided ones keep waiting. Only when the owner says to go on.",
  input: RunInput,
  options: { namespace: "cleanup" },
  execute: (input: typeof RunInput.Type, context: Tool.Context) =>
    Effect.gen(function* () {
      const view = yield* viewOf(options, input.run, context.sessionID);
      const after = yield* decide(options, {
        run: view.ref,
        decisions: [],
        discardChanges: false,
        hold: false,
      });
      const was = new Map(view.steps.map((step) => [step.ref, step.state]));
      const changed = after.steps.filter((step) => was.get(step.ref) !== step.state);
      return {
        content: [
          `Continued ${after.ref}: ${after.status}.`,
          ...changed.map(
            (step) => `${step.ref} ${tilde(step.subject, homeOf(options))}: ${step.state}`,
          ),
          runText(after, homeOf(options)),
        ].join("\n"),
      };
    }).pipe(Effect.mapError((error) => (error instanceof Tool.Error ? error : fail(error)))),
});

export const registerTools = (ctx: Plugin.Context, options: CliOptions) =>
  ctx.tool.transform((editor) => {
    editor.namespace({
      name: "cleanup",
      description:
        "Mac cleanup runs: what waits for the owner's decision, recording it, continuing the run. Never decide for the owner.",
    });
    editor.add(stepsTool(options));
    editor.add(decideTool(options));
    editor.add(continueTool(options));
    editor.add(prTool(ctx, options));
  });
