// Works without a valid config, so a client can create the first one.
import { existsSync } from "node:fs";
import { Effect, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { ConfigError } from "../errors.ts";
import { nowSeconds } from "../system/clock.ts";
import { ConfigFiles } from "../system/ConfigFiles.ts";
import { mayChange } from "../system/Place.ts";
import { Store } from "../store/Store.ts";
import type { ConfigFile } from "../domain/configFile.ts";
import { configJson } from "./json.ts";
import { configAndStore } from "./layers.ts";
import { cleanup, runAndPrint } from "./shared.ts";

const parse = (path: string, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(text).pipe(
    Effect.mapError(() => new ConfigError({ path, message: "--set: not JSON" })),
  );

const recorded = (path: string, file: ConfigFile) =>
  Effect.gen(function* () {
    const revision = yield* (yield* Store).syncConfigRevision(file, yield* nowSeconds);
    return { path, config: revision.file, revision: revision.id };
  });

const program = (path: string, set: Option.Option<string>) =>
  Effect.gen(function* () {
    const files = yield* ConfigFiles;
    if (Option.isSome(set)) {
      yield* mayChange("replacing the config");
      return yield* recorded(path, yield* files.write(path, yield* parse(path, set.value)));
    }
    if (!existsSync(path)) return { path, config: null, revision: null };
    return yield* recorded(path, yield* files.read(path));
  });

export const configCommand = Command.make(
  "config",
  {
    set: Flag.optional(Flag.String("set")).pipe(
      Flag.withDescription("Replace the config with this JSON, once it passes the schema"),
    ),
  },
  ({ set }) =>
    Effect.gen(function* () {
      const { config } = yield* cleanup;
      // Needs the config file and the store, not the services a run needs.
      yield* runAndPrint(
        program(config, set),
        { text: (out) => JSON.stringify(out.config, null, 2), json: configJson },
        configAndStore(),
      );
    }),
).pipe(Command.withDescription("Print the config, or replace it with --set <json>"));
