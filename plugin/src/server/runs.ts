import { mkdir } from "node:fs/promises";
import type { Plugin } from "@opencode/plugin/effect";
import { Effect } from "effect";
import { ExitCode } from "../../../src/contract/commandLine.ts";
import { StatusJson } from "../../../src/contract/run.ts";
import { type CliOptions, failed, runCli, startCli, writable } from "../cli.ts";
import type { RunScope } from "../rpc.ts";
import { createSession, tell } from "./opencode.ts";
import { REVIEW_MODEL, REVIEW_PROVIDER } from "./reviewModel.ts";

// Null when there is no config file to read yet (its own exit code).
export const status = (options: CliOptions) =>
  runCli(options, ["status"], StatusJson).pipe(
    Effect.catchTag("CliFailed", (error) =>
      error.code === ExitCode.NoConfig ? Effect.succeed(null) : Effect.fail(error),
    ),
  );

// The CLI's flags for a scope: none for everything.
export const scopeArgs = (scope: RunScope | undefined): ReadonlyArray<string> => {
  if (scope === undefined || scope._tag === "All") return [];
  return [scope._tag === "Project" ? "--project" : "--worktree", scope.path];
};

export const startRun = (
  ctx: Plugin.Context,
  options: CliOptions,
  parent: string | null,
  scope?: RunScope,
) =>
  Effect.gen(function* () {
    yield* writable(options, "starting a run");
    const now = yield* status(options);
    if (now === null) return yield* failed("there is no config yet");
    if (now.running) return yield* failed("a cleanup is already running");
    // In the config's session folder, outside any project; the plugin gives
    // every session the mac-cleanup skill.
    yield* Effect.promise(() => mkdir(now.sessionDir, { recursive: true }));
    // With the review model, the run's report is answered with the review
    // block at once, without an LLM; the owner picks a model to talk.
    const session = yield* createSession(ctx, {
      title: "Mac cleanup",
      directory: now.sessionDir,
      parent,
      model: { providerID: REVIEW_PROVIDER, id: REVIEW_MODEL },
    });
    yield* startCli(options, ["apply", "--session", session, ...scopeArgs(scope)]);
    if (parent !== null) {
      yield* tell(
        ctx,
        parent,
        "Mac cleanup started in a session of its own, under this one. It reports there and waits for your consent before trashing anything.",
      ).pipe(Effect.ignore);
    }
    return { session };
  });

// `/cleanup` in any session starts a run in a session under it.
export const cleanupCommand = (ctx: Plugin.Context, options: CliOptions) =>
  ctx.command.transform((editor) => {
    editor.add({
      name: "cleanup",
      description: "Start a Mac cleanup run in its own session",
      execute: (input) =>
        startRun(ctx, options, String(input.sessionID)).pipe(
          Effect.asVoid,
          Effect.catch((error) =>
            tell(ctx, String(input.sessionID), `Mac cleanup did not start: ${error.message}.`),
          ),
          Effect.ignore,
        ),
    });
  });
