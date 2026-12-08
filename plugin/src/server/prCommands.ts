import { type Plugin, Tool } from "@opencode/plugin/effect";
import { Effect, Schema } from "effect";
import { tilde } from "../../../src/domain/paths.ts";
import { type CliOptions, homeOf, runCli } from "../cli.ts";
import type { CleanResult, PrPreview } from "../rpc.ts";
import { moveSession, refreshWorktrees, sessionPlace, tell } from "./opencode.ts";
import { cleanSession, type PrPorts, prStatus } from "./prClean.ts";

export const prPorts = (ctx: Plugin.Context, options: CliOptions): PrPorts => ({
  cli: (args) => runCli(options, args, Schema.Unknown),
  session: (session) => sessionPlace(ctx, session),
  refreshWorktrees: (projectID) => refreshWorktrees(ctx, projectID),
  moveSession: (session, directory) => moveSession(ctx, session, directory),
});

// The block the window renders as the preview with a Clean button.
export const prBlock = (session: string) =>
  ["```mac-cleanup", JSON.stringify({ view: "pr", session }), "```"].join("\n");

export const previewText = (preview: PrPreview, home: string) =>
  [
    `Pull request #${preview.pr.number} was merged (${preview.pr.url}). Cleaning up ${tilde(preview.directory, home)} would:`,
    ...preview.steps.map((step) => `- ${step.description}`),
    `Then this session moves to ${tilde(preview.mainRepo, home)}.`,
  ].join("\n");

const NOTHING = "This session's worktree has no merged pull request to clean up.";

const resultText = (result: CleanResult, home: string) => {
  if (result.outcome === "Changed") {
    return result.preview === null
      ? `The plan changed since the preview, and nothing was done. ${NOTHING}`
      : `The plan changed since the preview, and nothing was done. The new plan:\n${previewText(result.preview, home)}\nFingerprint: ${result.preview.fingerprint}`;
  }
  const lines = result.steps.map(
    (step) =>
      `- ${step.description}: ${step.state}${step.reason === null ? "" : ` (${step.reason})`}`,
  );
  const moved =
    result.movedTo === null
      ? "The session stays where it is."
      : `The session moved to ${tilde(result.movedTo, home)}.`;
  const head = result.outcome === "Cleaned" ? "Cleaned up." : "Not everything was cleaned up.";
  return [head, ...lines, moved].join("\n");
};

// `/clean` in a worktree's session: the preview, with the Clean button.
export const cleanCommand = (ctx: Plugin.Context, options: CliOptions) =>
  ctx.command.transform((editor) => {
    editor.add({
      name: "clean",
      description: "Clean up this session's worktree after its pull request was merged",
      execute: (input) => {
        const session = String(input.sessionID);
        return prStatus(prPorts(ctx, options), session).pipe(
          Effect.map((preview) =>
            preview === null
              ? NOTHING
              : `${previewText(preview, homeOf(options))}\n\n${prBlock(session)}`,
          ),
          Effect.catch((error) => Effect.succeed(`Mac cleanup could not tell: ${error.message}.`)),
          Effect.flatMap((text) => tell(ctx, session, text)),
          Effect.ignore,
        );
      },
    });
  });

const PrInput = Schema.Struct({
  confirm: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The fingerprint of the preview the owner agreed to. Omit it to get the preview; pass it only after the owner said yes to that preview.",
    }),
  ),
});

const fail = (error: { readonly message: string }) => new Tool.Error({ message: error.message });

export const prTool = (ctx: Plugin.Context, options: CliOptions) => ({
  name: "pr",
  description:
    "After this session's pull request was merged: without `confirm`, show what cleaning up would remove (the worktree, the local branch, the remote branch). Show the preview to the owner and ask; only when they agree, call again with `confirm` set to the preview's fingerprint. Never confirm on your own.",
  input: PrInput,
  options: { namespace: "cleanup" },
  execute: (input: typeof PrInput.Type, context: Tool.Context) => {
    const ports = prPorts(ctx, options);
    const session = String(context.sessionID);
    const answer =
      input.confirm === undefined
        ? prStatus(ports, session).pipe(
            Effect.map((preview) =>
              preview === null
                ? NOTHING
                : `${previewText(preview, homeOf(options))}\nFingerprint: ${preview.fingerprint}\n\nShow the owner this block and ask before confirming:\n${prBlock(session)}`,
            ),
          )
        : cleanSession(ports, session, input.confirm).pipe(
            Effect.map((result) => resultText(result, homeOf(options))),
          );
    return answer.pipe(
      Effect.map((content) => ({ content })),
      Effect.mapError(fail),
    );
  },
});
