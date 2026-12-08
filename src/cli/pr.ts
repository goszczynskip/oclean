import { Option } from "effect";
import { Command, Flag } from "effect/cli";
import type { PrCleanedJson } from "../contract/pr.ts";
import type { MergedPr } from "../contract/pr.ts";
import { cleanMergedPr, mergedPr } from "../workflows/mergedPr.ts";
import { mergedPrJson, prCleanedJson } from "./json.ts";
import { live } from "./layers.ts";
import { pathArgument, runAndPrint } from "./shared.ts";

const renderPlan = (plan: MergedPr | null) =>
  plan === null
    ? "No merged pull request to clean up here."
    : [
        `Pull request #${plan.pr.number} was merged (${plan.pr.url}). Cleaning up would:`,
        ...plan.steps.map((step) => `- ${step.description}`),
        `Fingerprint: ${plan.fingerprint}`,
      ].join("\n");

const renderCleaned = (cleaned: PrCleanedJson) =>
  [
    cleaned.outcome,
    ...cleaned.steps.map(
      (step) =>
        `- ${step.description}: ${step.state}${step.reason === null ? "" : ` (${step.reason})`}`,
    ),
  ].join("\n");

export const prCommand = Command.make(
  "pr",
  {
    worktree: pathArgument,
    clean: Flag.optional(Flag.String("clean")).pipe(
      Flag.withDescription("Clean up, only if the plan still has this fingerprint"),
    ),
  },
  ({ worktree, clean }) =>
    Option.isSome(clean)
      ? runAndPrint(
          cleanMergedPr(worktree, clean.value),
          { text: renderCleaned, json: prCleanedJson },
          live({ changes: "apply" }),
        )
      : runAndPrint(
          mergedPr(worktree),
          { text: renderPlan, json: mergedPrJson },
          live({ sync: false }),
        ),
).pipe(
  Command.withDescription(
    "A worktree whose pull request was merged: what cleaning it up would remove; --clean <fingerprint> does it",
  ),
);
