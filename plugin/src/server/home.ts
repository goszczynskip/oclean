// The home session uses the review model, so it costs no LLM until the owner picks a model to talk.
// The plugin stores nothing of its own: the home session is found again by its title and folder.
import { mkdir } from "node:fs/promises";
import type { Plugin } from "@opencode/plugin/effect";
import { Effect } from "effect";
import { type CliOptions, stateDirOf } from "../cli.ts";
import type { Status } from "../rpc.ts";
import { createSession, newestSessionTitled } from "./opencode.ts";
import { REVIEW_MODEL, REVIEW_PROVIDER } from "./reviewModel.ts";
import { status } from "./runs.ts";

const HOME_TITLE = "Mac cleanup";

// The session of the newest run, when it has one.
export const newestRunSession = (now: Status | null) => {
  const latest = now?.latest;
  if (latest === undefined || latest === null) return null;
  const found = Object.entries(now?.sessions ?? {}).find(([, ref]) => ref === latest.ref);
  return found === undefined ? null : found[0];
};

// The home session made before, while OpenCode still has it.
const knownHome = (ctx: Plugin.Context, directory: string) =>
  newestSessionTitled(ctx, { directory, title: HOME_TITLE }).pipe(Effect.orElseSucceed(() => null));

const newHome = (ctx: Plugin.Context, directory: string) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => mkdir(directory, { recursive: true }));
    return yield* createSession(ctx, {
      title: HOME_TITLE,
      directory,
      parent: null,
      model: { providerID: REVIEW_PROVIDER, id: REVIEW_MODEL },
    });
  });

export const openHome = (ctx: Plugin.Context, options: CliOptions) =>
  Effect.gen(function* () {
    // Without a config there is no run, and sessions go to the state folder.
    const now = yield* status(options).pipe(Effect.orElseSucceed(() => null));
    const directory = now?.sessionDir ?? stateDirOf(options);
    const session =
      newestRunSession(now) ??
      (yield* knownHome(ctx, directory)) ??
      (yield* newHome(ctx, directory));
    return { session };
  });
