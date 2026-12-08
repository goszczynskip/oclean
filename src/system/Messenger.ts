// Session messages are synthetic: they show in the session and give its agent context; only one that
// asks wakes the agent.
import { mkdir } from "node:fs/promises";
import { Context, Effect, Layer, Schema } from "effect";
import { CommandFailed } from "../errors.ts";
import { type AbsolutePath, SessionId } from "../domain/primitives.ts";
import { exec } from "./exec.ts";

export interface MessengerApi {
  readonly notify: (title: string, text: string) => Effect.Effect<void>;
  // A new session in `directory` (the config's session folder, outside any
  // project), created if missing. The plugin gives every session the
  // mac-cleanup skill.
  readonly createSession: (
    title: string,
    directory: AbsolutePath,
  ) => Effect.Effect<SessionId, CommandFailed>;
  readonly rename: (session: SessionId, title: string) => Effect.Effect<void>;
  // `ask`: the session's agent answers it, as it would a prompt.
  readonly toSession: (
    session: SessionId,
    description: string,
    text: string,
    ask?: boolean,
  ) => Effect.Effect<void, CommandFailed>;
}

const api = (method: string, path: string, body: unknown) =>
  exec("opencode", ["api", method, path, "--data", JSON.stringify(body)]);

const Created = Schema.fromJsonString(Schema.Struct({ data: Schema.Struct({ id: SessionId }) }));

const ensureDir = (directory: AbsolutePath) =>
  Effect.tryPromise({
    try: () => mkdir(directory, { recursive: true }),
    catch: (error) => new CommandFailed({ command: `mkdir ${directory}`, message: String(error) }),
  });

const createSession = (title: string, directory: AbsolutePath) =>
  ensureDir(directory).pipe(
    Effect.andThen(
      api("post", "/api/session", {
        title,
        location: { directory },
        // The plugin's review model: it answers the run's report with the
        // review block, without an LLM. The owner picks a model to talk.
        model: { providerID: "mac-cleanup", id: "review" },
      }),
    ),
    Effect.flatMap((out) => Schema.decodeEffect(Created)(out)),
    Effect.map((created) => created.data.id),
    Effect.mapError((error) =>
      error._tag === "CommandFailed"
        ? error
        : new CommandFailed({ command: "opencode api post /api/session", message: error.message }),
    ),
  );

export class Messenger extends Context.Service<Messenger, MessengerApi>()("mac-cleanup/Messenger") {
  static readonly Live = Layer.succeed(Messenger, {
    notify: (title, text) =>
      exec("osascript", [
        "-e",
        `display notification ${JSON.stringify(text)} with title ${JSON.stringify(title)}`,
      ]).pipe(Effect.ignore),
    createSession,
    rename: (session, title) =>
      api("patch", `/api/session/${session}`, { title }).pipe(Effect.ignore),
    toSession: (session, description, text, ask = false) =>
      api("post", `/api/session/${session}/synthetic`, { text, description, resume: ask }).pipe(
        Effect.asVoid,
      ),
  });
}
