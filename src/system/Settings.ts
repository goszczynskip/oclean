// A bad config file stops the program with a message naming it.
import { resolve } from "node:path";
import { Context, Effect, Layer } from "effect";
import { AbsolutePath } from "../domain/primitives.ts";
import { type Config, resolveConfig } from "../domain/config.ts";
import type { ConfigFile } from "../domain/configFile.ts";
import { ConfigFiles } from "./ConfigFiles.ts";
import { Place } from "./Place.ts";

export interface SettingsApi {
  readonly config: Config;
  // The config file as written, which the store records as a revision.
  readonly file: ConfigFile;
  // Where it is: part of the running cleanup (plan/surveyed.ts runningNow).
  readonly path: AbsolutePath;
}

export class Settings extends Context.Service<Settings, SettingsApi>()("mac-cleanup/Settings") {
  static readonly layer = (configFile: string) =>
    Layer.effect(
      Settings,
      Effect.gen(function* () {
        const { home } = yield* Place;
        const file = yield* (yield* ConfigFiles).read(configFile);
        return {
          config: resolveConfig(file, home),
          file,
          path: AbsolutePath.make(resolve(configFile)),
        };
      }),
    );
}
