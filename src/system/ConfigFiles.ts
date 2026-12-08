// Read and written only through the loader (domain/config.ts loadConfig), so a file this program
// writes always loads again. A write goes to a temporary file and is renamed over the old one.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Context, Effect, Layer, Result, Schema } from "effect";
import { ConfigError, ConfigMissing } from "../errors.ts";
import { loadConfig } from "../domain/config.ts";
import { ConfigFile } from "../domain/configFile.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import { Place } from "./Place.ts";

const encode = Schema.encodeEffect(ConfigFile);

export interface ConfigFilesApi {
  readonly read: (path: string) => Effect.Effect<ConfigFile, ConfigError | ConfigMissing>;
  readonly write: (path: string, config: unknown) => Effect.Effect<ConfigFile, ConfigError>;
}

const fromJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const parsed = (path: string, text: string) =>
  fromJson(text).pipe(
    Effect.mapError((error) => new ConfigError({ path, message: error.message })),
  );

const valid = (path: string, raw: unknown, home: AbsolutePath) => {
  const loaded = loadConfig(raw, home);
  return Result.isFailure(loaded)
    ? Effect.fail(new ConfigError({ path, message: loaded.failure }))
    : Effect.succeed(loaded.success.file);
};

const read = (home: AbsolutePath) => (path: string) =>
  Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: () => new ConfigMissing({ path }),
  }).pipe(
    Effect.flatMap((text) => parsed(path, text)),
    Effect.flatMap((raw) => valid(path, raw, home)),
  );

const write = (home: AbsolutePath) => (path: string, config: unknown) =>
  Effect.gen(function* () {
    const file = yield* valid(path, config, home);
    const encoded = yield* encode(file).pipe(
      Effect.mapError((error) => new ConfigError({ path, message: error.message })),
    );
    const partial = `${path}.partial`;
    yield* Effect.tryPromise({
      try: async () => {
        // The first config of an installed package goes to ~/.config/oclean/, which may not be there.
        await mkdir(dirname(path), { recursive: true });
        await writeFile(partial, `${JSON.stringify(encoded, null, 2)}\n`);
        await rename(partial, path);
      },
      catch: (cause) => new ConfigError({ path, message: String(cause) }),
    });
    return file;
  });

// Two entries naming one folder are told by the home folder the Place has.
export class ConfigFiles extends Context.Service<ConfigFiles, ConfigFilesApi>()(
  "mac-cleanup/ConfigFiles",
) {
  static readonly Live = Layer.effect(
    ConfigFiles,
    Effect.map(Effect.service(Place), ({ home }) => ({ read: read(home), write: write(home) })),
  );
}
