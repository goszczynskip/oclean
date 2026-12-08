// The CLI is the only thing that touches the disk, the database and the config; the plugin only
// asks it, decoding with the CLI's own contract (src/contract).
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Data, Effect, Schema } from "effect";
import { AbsolutePath } from "../../src/domain/primitives.ts";
import { ocleanVersionOf, ownVersion, packageRoot } from "../../src/ownFiles.ts";
import { placeOf } from "../../src/system/Place.ts";
import { tracedCall } from "./diagnostics.ts";

const execFileAsync = promisify(execFile);

// Why a call failed: the CLI's reason, and its exit code (contract
// ExitCode; null when it did not run or exit).
export class CliFailed extends Data.TaggedError("CliFailed")<{
  readonly message: string;
  readonly code: number | null;
}> {}

// A failure of the plugin's own, not of a CLI call.
export const failed = (message: string) => new CliFailed({ message, code: null });

// Where the CLI works (its Place, src/system/Place.ts): another home, which
// confines it there; another state folder; read-only, for looking at a copy
// of a real database. Passed to it as OCLEAN_* variables.
// oxlint-disable-next-line no-redeclare -- a schema and its type share one name, as Effect does.
export const PlaceOptions = Schema.Struct({
  home: Schema.optionalKey(AbsolutePath),
  state: Schema.optionalKey(AbsolutePath),
  readOnly: Schema.optionalKey(Schema.Boolean),
});
export type PlaceOptions = typeof PlaceOptions.Type;

export interface CliOptions {
  // The Node that runs the CLI: Node 24 or later. The OpenCode service may not
  // have it on its PATH, so the plugin's options can name it.
  readonly node: string;
  readonly main: string;
  readonly config: string | undefined;
  // None: the user's home and state, read-write.
  readonly place?: PlaceOptions;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

const decodePlace = Schema.decodeUnknownEffect(PlaceOptions);

// The CLI beside this plugin: its source in a checkout, its bundle in the
// installed package, which ships no source (scripts/build.ts).
const ownCli = () => {
  const source = join(packageRoot, "src", "main.ts");
  return existsSync(source) ? source : join(packageRoot, "dist", "cli.js");
};

// The plugin and the CLI share one contract and one version: a CLI of
// another oclean version (the `cli` option naming another install or
// checkout) is refused before anything is asked of it.
export const versionRefusal = (main: string, own: string = ownVersion): string | null => {
  const theirs = ocleanVersionOf(main);
  return theirs === null || theirs === own
    ? null
    : `the CLI at ${main} is oclean ${theirs}, this plugin is ${own}; they share one contract, so install one version of both (or remove the plugin's "cli" option)`;
};

export const cliOptions = (options: Readonly<Record<string, unknown>>) =>
  decodePlace(options).pipe(
    Effect.mapError((error) => failed(`the plugin's options: ${error.message}`)),
    Effect.flatMap((place) => {
      const main = text(options["cli"]) || ownCli();
      const refusal = versionRefusal(main);
      if (refusal !== null) return Effect.fail(failed(refusal));
      return Effect.succeed<CliOptions>({
        node: text(options["node"]) || "node",
        main,
        config: text(options["config"]) || undefined,
        place,
      });
    }),
  );

// The CLI's environment variables for its place.
export const placeEnv = (place: PlaceOptions | undefined): Readonly<Record<string, string>> => ({
  ...(place?.home === undefined ? {} : { OCLEAN_HOME: place.home }),
  ...(place?.state === undefined ? {} : { OCLEAN_STATE: place.state }),
  ...(place?.readOnly === true ? { OCLEAN_READ_ONLY: "1" } : {}),
});

// What runs the CLI: this plugin's folder and the app's executable it runs in, which the CLI
// never removes (src/system/Place.ts `running`).
const runningEnv = (): Readonly<Record<string, string>> => ({
  OCLEAN_PLUGIN: resolve(import.meta.dirname, ".."),
  OCLEAN_HOST: process.execPath,
});

// The environment the CLI runs in: this process's, with its place and what runs it, and the span
// it runs in (diagnostics.ts tracedCall).
export const cliEnv = (options: CliOptions, traced: Readonly<Record<string, string>> = {}) => ({
  ...process.env,
  ...placeEnv(options.place),
  ...runningEnv(),
  ...traced,
});

// The words that start the CLI in its place from a shell: `env OCLEAN_…=…`,
// or none.
export const envWords = (options: CliOptions): ReadonlyArray<string> => {
  const pairs = Object.entries(placeEnv(options.place)).map(([name, value]) => `${name}=${value}`);
  return pairs.length === 0 ? [] : ["env", ...pairs];
};

// Where the CLI works with these options, as it derives it itself.
const placeOfCli = (options: CliOptions) =>
  placeOf({
    ...(options.place?.home === undefined ? {} : { OCLEAN_HOME: options.place.home }),
    ...(options.place?.state === undefined ? {} : { OCLEAN_STATE: options.place.state }),
  });

// The home the CLI looks at.
export const homeOf = (options: CliOptions) => placeOfCli(options).home;

// Where the CLI keeps its database.
export const stateDirOf = (options: CliOptions) => placeOfCli(options).state;

// Where the CLI keeps its diagnostics, which the plugin writes to as well (diagnostics.ts).
export const logsDirOf = (options: CliOptions) => placeOfCli(options).logs;

// Refuses what would change something when the plugin is read-only.
export const writable = (options: CliOptions, what: string) =>
  options.place?.readOnly === true
    ? Effect.fail(failed(`read-only: ${what} refused`))
    : Effect.void;

// What the CLI said on stderr: `cleanup: <reason>`.
export const reasonIn = (stderr: string) => stderr.trim().replace(/^cleanup: /, "");

// What a CLI that exited said, and its exit code.
const failureOf = (cause: unknown) => {
  const { stderr, code } = cause as { readonly stderr?: unknown; readonly code?: unknown };
  const said = reasonIn(text(stderr));
  return new CliFailed({
    message: said === "" ? String(cause) : said,
    code: typeof code === "number" ? code : null,
  });
};

export const configArgs = (options: CliOptions) =>
  options.config === undefined ? [] : ["--config", options.config];

// Starts a command that may run for long, such as `apply`, on its own: it
// outlives this request and the server part, and nothing waits for it.
export const startCli = (options: CliOptions, args: ReadonlyArray<string>) =>
  tracedCall(args, (traced) =>
    Effect.try({
      try: () => {
        const child = spawn(options.node, [options.main, ...args, ...configArgs(options)], {
          env: cliEnv(options, traced),
          detached: true,
          stdio: "ignore",
        });
        child.unref();
      },
      catch: (cause) => failed(String(cause)),
    }),
  );

// How long a CLI call may take. Reading and planning answer within minutes;
// acting on a run (`apply --continue`) takes as long as its steps do, so it
// has only a safety bound: a run is stopped by the owner's abort (the job is
// interrupted, which ends the CLI), and one cut short is resumed, never
// killed half-way by a clock. Measuring has its own job (server/measure.ts).
export type CliWork = "Quick" | "Acting";

const LIMITS: Readonly<Record<CliWork, number>> = {
  Quick: 10 * 60_000,
  Acting: 12 * 60 * 60_000,
};

export const runCli = <S extends Schema.Top>(
  options: CliOptions,
  args: ReadonlyArray<string>,
  output: S,
  work: CliWork = "Quick",
) =>
  tracedCall(args, (traced) =>
    Effect.tryPromise({
      try: (signal) =>
        execFileAsync(options.node, [options.main, ...args, "--json", ...configArgs(options)], {
          signal,
          env: cliEnv(options, traced),
          timeout: LIMITS[work],
          maxBuffer: 64 * 1024 * 1024,
        }),
      catch: failureOf,
    }).pipe(
      Effect.flatMap(({ stdout }) => Schema.decodeEffect(Schema.fromJsonString(output))(stdout)),
      Effect.mapError((error) => (error._tag === "CliFailed" ? error : failed(error.message))),
    ),
  );

// What a port printed (already parsed), as the CLI's contract says it is.
export const decodeCli =
  <S extends Schema.Codec<unknown, unknown>>(schema: S) =>
  (printed: unknown) =>
    Schema.decodeUnknownEffect(schema)(printed).pipe(
      Effect.mapError((error) => failed(error.message)),
    );
