// Every path of the program's own, derived once from the environment, which the plugin's options
// `home`, `state` and `readOnly` set:
// - OCLEAN_HOME: another home, which confines the program to it: its Trash is <home>/.Trash, its
//   tools see only that home, and no step acts outside it (engine/confinement.ts, system/exec.ts,
//   system/folderTrash.ts);
// - OCLEAN_STATE: the folder of the database (cleanup.db), the lock, the apps' icons and the
//   diagnostics (logs/, system/telemetry/files.ts);
// - OCLEAN_READ_ONLY=1: every command that changes something refuses (a copy of a database);
// - OCLEAN_PLUGIN, OCLEAN_HOST: set by the plugin (plugin/src/cli.ts), its own folder and the
//   executable of the app it runs in: with the program's own checkout they are what runs
//   (`running`), which nothing removes (engine/protection.ts).
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { ConfigError, Refused } from "../errors.ts";
import { AbsolutePath } from "../domain/primitives.ts";
import type { RunningPart } from "../domain/running.ts";
import { packageRoot } from "../ownFiles.ts";

// oxlint-disable-next-line no-redeclare -- a schema and its type share one name, as Effect does.
const Environment = Schema.Struct({
  OCLEAN_HOME: Schema.optionalKey(AbsolutePath),
  OCLEAN_STATE: Schema.optionalKey(AbsolutePath),
  OCLEAN_READ_ONLY: Schema.optionalKey(Schema.Literals(["0", "1"])),
  OCLEAN_PLUGIN: Schema.optionalKey(AbsolutePath),
  OCLEAN_HOST: Schema.optionalKey(AbsolutePath),
});
type Environment = typeof Environment.Type;

export interface PlaceApi {
  readonly home: AbsolutePath;
  // The program was given a home of its own and acts only inside it.
  readonly confined: boolean;
  // Where a confined program's Trash is; null: the system's.
  readonly trash: AbsolutePath | null;
  readonly state: AbsolutePath;
  readonly database: string;
  readonly lockFile: string;
  // The apps' icons, as PNG (system/appIcon.ts).
  readonly icons: string;
  // Logs, spans and metrics, kept locally (system/telemetry/files.ts).
  readonly logs: string;
  readonly readOnly: boolean;
  // What runs: never removed (domain/running.ts). The config file is the Settings' (plan/surveyed.ts).
  readonly running: ReadonlyArray<RunningPart>;
}

// Where a path leads; itself when it cannot be resolved (not there yet: a state folder).
export const realOf = (path: string) => {
  try {
    return AbsolutePath.make(realpathSync.native(path));
  } catch {
    return AbsolutePath.make(resolve(path));
  }
};

// The app bundle an executable is in (the outermost: a helper's app is its app's), or the
// executable itself outside any.
const bundleOf = (exe: AbsolutePath) => {
  const at = exe.indexOf(".app/");
  return at === -1 ? exe : AbsolutePath.make(exe.slice(0, at + ".app".length));
};

// Where the dependencies the program loads at run time are: in a checkout inside its own
// node_modules; in an installed package beside it (npm's node_modules, OpenCode's plugin cache).
const RUNTIME_DEPENDENCIES = ["better-sqlite3"];

const resolver = createRequire(import.meta.url);

const dependencyFolders = (): ReadonlyArray<string> =>
  RUNTIME_DEPENDENCIES.flatMap((name) => {
    try {
      return [dirname(resolver.resolve(`${name}/package.json`))];
    } catch {
      return [];
    }
  });

// What runs, from where it is: the program's package (a checkout with src/, plugin/, plugin/dist
// and node_modules, or the installed package with dist/), the dependencies it loads, the Node it
// runs on (a version manager's or Homebrew's version folder holds it), its state folder, and what
// the plugin said: its own folder and the app it runs in.
export interface RunningFrom {
  readonly pkg: string;
  readonly dependencies: ReadonlyArray<string>;
  readonly node: string;
  readonly state: string;
  readonly plugin?: string | undefined;
  readonly host?: string | undefined;
}

export const runningParts = (from: RunningFrom): ReadonlyArray<RunningPart> => [
  ...[from.pkg, ...from.dependencies, from.node, from.state].map(
    (path) => ({ path: realOf(path), of: "cleanup" }) as const,
  ),
  ...(from.plugin === undefined ? [] : [{ path: realOf(from.plugin), of: "cleanup" } as const]),
  ...(from.host === undefined ? [] : [{ path: bundleOf(realOf(from.host)), of: "host" } as const]),
];

const runningOf = (given: Environment, state: AbsolutePath) =>
  runningParts({
    pkg: packageRoot,
    dependencies: dependencyFolders(),
    node: process.execPath,
    state,
    plugin: given.OCLEAN_PLUGIN,
    host: given.OCLEAN_HOST,
  });

// The place for a home and a state folder, as the environment names them.
export const placeOf = (given: Environment): PlaceApi => {
  const home = given.OCLEAN_HOME ?? AbsolutePath.make(homedir());
  const confined = given.OCLEAN_HOME !== undefined;
  const state = given.OCLEAN_STATE ?? AbsolutePath.make(join(home, ".local/state/mac-cleanup"));
  return {
    home,
    confined,
    trash: confined ? AbsolutePath.make(join(home, ".Trash")) : null,
    state,
    database: join(state, "cleanup.db"),
    lockFile: join(state, "cleanup.lock"),
    icons: join(state, "icons"),
    logs: join(state, "logs"),
    readOnly: given.OCLEAN_READ_ONLY === "1",
    running: runningOf(given, state),
  };
};

const decodeEnvironment = Schema.decodeUnknownEffect(Environment);

// The place this process was started in; a malformed variable stops it.
export const readPlace = (env: Readonly<Record<string, string | undefined>>) =>
  decodeEnvironment(env).pipe(
    Effect.map(placeOf),
    Effect.mapError(
      (error) => new ConfigError({ path: "the environment (OCLEAN_*)", message: error.message }),
    ),
  );

const decodeEarly = Schema.decodeUnknownOption(Environment);

// The place, for what is set up before the Place is read: paths shown
// relative to its home (`~/…`), and the tools' environment (system/exec.ts).
// A malformed environment stops the program before either is used
// (readPlace).
export const earlyPlace = (): PlaceApi =>
  placeOf(Option.getOrElse(decodeEarly(process.env), () => ({})));

export class Place extends Context.Service<Place, PlaceApi>()("mac-cleanup/Place") {
  static readonly layer = Layer.effect(Place, readPlace(process.env));

  static readonly fixed = (place: PlaceApi) => Layer.succeed(Place, place);
}

// Fails when the program may change nothing: what a command that changes
// something does first.
export const mayChange = (what: string) =>
  Effect.flatMap(Effect.service(Place), ({ readOnly }) =>
    readOnly
      ? Effect.fail(new Refused({ message: `read-only (OCLEAN_READ_ONLY=1): ${what} refused` }))
      : Effect.void,
  );
