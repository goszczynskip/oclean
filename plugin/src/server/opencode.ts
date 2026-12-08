// The SDK types every failure as unknown; each call here names it at once as an OpenCodeFailed, so
// nothing else sees unknown.
// oxlint-disable effecttsgo/any-unknown-in-error-context -- the SDK's failures are unknown until mapped here.
import type { Plugin } from "@opencode/plugin/effect";
import { Data, Effect } from "effect";

export class OpenCodeFailed extends Data.TaggedError("OpenCodeFailed")<{
  readonly message: string;
}> {}

type Ctx = Plugin.Context;
type CreateInput = NonNullable<Parameters<Ctx["session"]["create"]>[0]>;
type SessionID = NonNullable<CreateInput["parentID"]>;
type Directory = NonNullable<CreateInput["location"]>["directory"];
type ModelRef = NonNullable<CreateInput["model"]>;
type AutomationInput = Parameters<Ctx["experimental"]["automation"]["create"]>[0];

const named = (operation: string) => (cause: unknown) =>
  new OpenCodeFailed({ message: `${operation}: ${String(cause)}` });

export const createSession = (
  ctx: Ctx,
  input: {
    readonly title: string;
    readonly directory: string;
    readonly parent: string | null;
    readonly model: { readonly providerID: string; readonly id: string };
  },
) =>
  ctx.session
    .create({
      title: input.title,
      location: { directory: input.directory as Directory },
      model: input.model as ModelRef,
      ...(input.parent === null ? {} : { parentID: input.parent as SessionID }),
    })
    .pipe(
      Effect.map((session) => String(session.id)),
      Effect.mapError(named("create a session")),
    );

// A message in a session that does not wake its agent.
export const tell = (ctx: Ctx, session: string, text: string) =>
  ctx.session
    .synthetic({ sessionID: session as SessionID, text, description: "Mac cleanup", resume: false })
    .pipe(Effect.asVoid, Effect.mapError(named("post to the session")));

export const listAutomations = (ctx: Ctx) =>
  ctx.experimental.automation.list().pipe(Effect.mapError(named("list automations")));

export const deleteAutomation = (ctx: Ctx, id: string) =>
  ctx.experimental.automation
    .delete({
      automationID: id as Parameters<
        Ctx["experimental"]["automation"]["delete"]
      >[0]["automationID"],
    })
    .pipe(Effect.mapError(named("delete an automation")));

export const createAutomation = (ctx: Ctx, input: AutomationInput) =>
  ctx.experimental.automation
    .create(input)
    .pipe(Effect.asVoid, Effect.mapError(named("create an automation")));

type ProjectID = Parameters<Ctx["worktree"]["refresh"]>[0]["projectID"];
type MoveTarget = Parameters<Ctx["session"]["move"]>[0]["directory"];

type ListDirectory = NonNullable<Parameters<Ctx["session"]["list"]>[0]>["directory"];

// The newest top-level session titled `title` that works in `directory`; null for none.
export const newestSessionTitled = (ctx: Ctx, input: { directory: string; title: string }) =>
  ctx.session
    .list({
      directory: input.directory as ListDirectory,
      search: input.title,
      parentID: null,
      order: "desc",
      limit: 20,
    })
    .pipe(
      Effect.map((page) => {
        const found = page.data.find(
          (info) =>
            info.title === input.title && String(info.location.directory) === input.directory,
        );
        return found === undefined ? null : String(found.id);
      }),
      Effect.mapError(named("list sessions")),
    );

// Where a session works: its directory and project.
export const sessionPlace = (ctx: Ctx, session: string) =>
  ctx.session.get({ sessionID: session as SessionID }).pipe(
    Effect.map((info) => ({
      directory: String(info.location.directory),
      projectID: String(info.projectID),
    })),
    Effect.mapError(named("read the session")),
  );

export const refreshWorktrees = (ctx: Ctx, projectID: string) =>
  ctx.worktree
    .refresh({ projectID: projectID as ProjectID })
    .pipe(Effect.mapError(named("refresh the worktrees")));

export const moveSession = (ctx: Ctx, session: string, directory: string) =>
  ctx.session
    .move({ sessionID: session as SessionID, directory: directory as MoveTarget })
    .pipe(Effect.mapError(named("move the session")));
