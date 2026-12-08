// Closes an app the way its profile says (workflows/prepare.ts): its Quit Apple Event, as its Quit
// menu does (it may ask to save; never force-quit), or a command of its own. The quit waits a few
// seconds for an answer: an app showing a question (save? confirm quitting?) does not answer, and
// says so instead of holding the cleanup for a minute. Tests use a double; nothing here runs in a
// test. A confined program (Place.ts) closes only the apps of its own home.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { Context, Duration, Effect, Layer } from "effect";
import { CommandFailed } from "../errors.ts";
import { execOutcome, type Outcome } from "./exec.ts";

export type QuitOutcome =
  | { readonly _tag: "Quit" }
  // It got the quit and has not answered: it is asking the owner something.
  | { readonly _tag: "Asking" }
  // It answered and has not gone within the wait.
  | { readonly _tag: "StillRunning" }
  // macOS did not let this program send it the quit (Automation, -1743).
  | { readonly _tag: "NotPermitted" }
  // It could not be asked, or said no (the owner cancelled a save).
  | { readonly _tag: "Refused"; readonly message: string };

export interface AppControlApi {
  readonly quit: (bundleId: string) => Effect.Effect<QuitOutcome>;
  // Where the app with this id is; null when macOS does not know it.
  readonly bundlePath: (bundleId: string) => Effect.Effect<string | null>;
  // Runs a command of the app's own (its profile's), then waits for the app to be gone.
  readonly command: (
    bundleId: string,
    argv: readonly [string, ...Array<string>],
  ) => Effect.Effect<QuitOutcome>;
  readonly shutdownSimulators: Effect.Effect<void, CommandFailed>;
}

export type Run = (
  argv: readonly [string, ...Array<string>],
  timeoutMs: number,
) => Effect.Effect<Outcome>;

const liveRun: Run = ([command, ...args], timeoutMs) =>
  execOutcome(command, args, { timeoutMs, maxOutputBytes: 1024 * 1024 });

export interface Waiting {
  readonly pollMs: number;
  // How long the app has to answer the quit, then to be gone.
  readonly answerSeconds: number;
  readonly withinMs: number;
}

const QUIT_WAIT: Waiting = { pollMs: 500, answerSeconds: 8, withinMs: 15_000 };
const COMMAND_MS = 60_000;

// The bundle id goes in as an argument, never inside the script's text.
const script = (...lines: ReadonlyArray<string>) => [
  "-e",
  "on run argv",
  ...lines.flatMap((line) => ["-e", line]),
  "-e",
  "end run",
];

const said = (outcome: Outcome) =>
  outcome._tag === "Exited" && outcome.code === 0 ? outcome.stdout.trim() : null;

const failure = (outcome: Outcome) => {
  if (outcome._tag === "TimedOut") return "it did not answer";
  if (outcome._tag === "Failed") return outcome.message;
  return (outcome.stderr ?? "").trim() || `exited ${outcome.code}`;
};

// AppleScript's error number, from osascript's "… (-1712)".
const errorNumber = (outcome: Outcome) => {
  if (outcome._tag !== "Exited") return null;
  const match = /\((-\d+)\)\s*$/.exec((outcome.stderr ?? "").trim());
  return match === null ? null : Number(match[1]);
};

const TIMED_OUT = -1712;
const UNKNOWN_APP = -1728;
const CANCELLED = -128;
const NOT_PERMITTED = -1743;

// Running unless macOS says it is not, or knows no app of that id any more (-1728: an app that
// quit from a folder LaunchServices does not keep); any other failure could not tell: running.
const isRunning = (run: Run, bundleId: string) =>
  run(
    [
      "/usr/bin/osascript",
      ...script("return application id (item 1 of argv) is running"),
      bundleId,
    ],
    10_000,
  ).pipe(
    Effect.map((outcome) => said(outcome) !== "false" && errorNumber(outcome) !== UNKNOWN_APP),
  );

// Asked every pollMs until it is gone or withinMs passed.
const gone = (run: Run, bundleId: string, waiting: Waiting) =>
  Effect.gen(function* () {
    const tries = Math.max(1, Math.ceil(waiting.withinMs / waiting.pollMs));
    for (let attempt = 0; attempt < tries; attempt += 1) {
      if (!(yield* isRunning(run, bundleId))) return true;
      yield* Effect.sleep(Duration.millis(waiting.pollMs));
    }
    return !(yield* isRunning(run, bundleId));
  });

// What a quit osascript failed says: not permitted, gone anyway, asking the owner something (no
// answer within the wait), cancelled, or why not.
const notQuit = (run: Run, bundleId: string, asked: Outcome) =>
  Effect.gen(function* () {
    const number = errorNumber(asked);
    if (number === NOT_PERMITTED) return { _tag: "NotPermitted" } satisfies QuitOutcome;
    if (!(yield* isRunning(run, bundleId))) return { _tag: "Quit" } satisfies QuitOutcome;
    return refusalOf(number, asked);
  });

const refusalOf = (number: number | null, asked: Outcome): QuitOutcome => {
  if (number === TIMED_OUT || asked._tag === "TimedOut") return { _tag: "Asking" };
  if (number === CANCELLED) return { _tag: "Refused", message: "it cancelled quitting" };
  return { _tag: "Refused", message: failure(asked) };
};

const quitWith =
  (run: Run, waiting: Waiting) =>
  (bundleId: string): Effect.Effect<QuitOutcome> =>
    Effect.gen(function* () {
      const asked = yield* run(
        [
          "/usr/bin/osascript",
          ...script(
            `with timeout of ${waiting.answerSeconds} seconds`,
            "tell application id (item 1 of argv) to quit",
            "end timeout",
          ),
          bundleId,
        ],
        (waiting.answerSeconds + 10) * 1000,
      );
      if (said(asked) === null) return yield* notQuit(run, bundleId, asked);
      return (yield* gone(run, bundleId, waiting)) ? { _tag: "Quit" } : { _tag: "StillRunning" };
    });

const pathWith = (run: Run) => (bundleId: string) =>
  run(
    [
      "/usr/bin/osascript",
      ...script("return POSIX path of (path to application id (item 1 of argv))"),
      bundleId,
    ],
    10_000,
  ).pipe(
    Effect.map((outcome) => {
      const path = said(outcome)?.replace(/\/$/, "") ?? "";
      return path === "" ? null : path;
    }),
  );

const commandWith =
  (run: Run, waiting: Waiting) =>
  (bundleId: string, argv: readonly [string, ...Array<string>]): Effect.Effect<QuitOutcome> =>
    Effect.gen(function* () {
      const ran = yield* run(argv, COMMAND_MS);
      if (said(ran) === null) return { _tag: "Refused", message: failure(ran) };
      return (yield* gone(run, bundleId, waiting)) ? { _tag: "Quit" } : { _tag: "StillRunning" };
    });

const shutdownWith = (run: Run) =>
  Effect.suspend(() => run(["/usr/bin/xcrun", "simctl", "shutdown", "all"], 60_000)).pipe(
    Effect.flatMap((outcome) =>
      said(outcome) === null
        ? Effect.fail(
            new CommandFailed({ command: "xcrun simctl shutdown all", message: failure(outcome) }),
          )
        : Effect.void,
    ),
  );

const liveApi = (run: Run, waiting: Waiting): AppControlApi => ({
  quit: quitWith(run, waiting),
  bundlePath: pathWith(run),
  command: commandWith(run, waiting),
  shutdownSimulators: shutdownWith(run),
});

const plistId = (run: Run, bundle: string) =>
  run(
    [
      "/usr/bin/plutil",
      "-extract",
      "CFBundleIdentifier",
      "raw",
      "-o",
      "-",
      join(bundle, "Contents", "Info.plist"),
    ],
    5_000,
  ).pipe(Effect.map((outcome) => said(outcome)));

// The apps in `<home>/Applications` by bundle id.
const homeApps = (run: Run, home: string) =>
  Effect.gen(function* () {
    const folder = join(home, "Applications");
    const names = yield* Effect.promise(() => readdir(folder).catch((): Array<string> => []));
    const bundles = names.filter((name) => name.endsWith(".app")).map((name) => join(folder, name));
    const ids = yield* Effect.forEach(bundles, (bundle) => plistId(run, bundle));
    return new Map(bundles.flatMap((bundle, at) => (ids[at] ? [[ids[at], bundle] as const] : [])));
  });

export class AppControl extends Context.Service<AppControl, AppControlApi>()(
  "mac-cleanup/AppControl",
) {
  static readonly live = (run: Run = liveRun, waiting: Waiting = QUIT_WAIT) =>
    Layer.succeed(AppControl, liveApi(run, waiting));

  // A confined program's: only an app of its own home is closed (a fixture's throwaway app);
  // any other is refused, unasked.
  static readonly confined = (home: string, run: Run = liveRun, waiting: Waiting = QUIT_WAIT) => {
    const api = liveApi(run, waiting);
    const refused: QuitOutcome = {
      _tag: "Refused",
      message: "a confined cleanup closes only the apps of its own home",
    };
    const own = (bundleId: string) =>
      homeApps(run, home).pipe(Effect.map((apps) => apps.get(bundleId) ?? null));
    return Layer.succeed(AppControl, {
      ...api,
      quit: (bundleId) =>
        Effect.flatMap(own(bundleId), (path) =>
          path === null ? Effect.succeed(refused) : api.quit(bundleId),
        ),
      bundlePath: own,
      command: (bundleId, argv) =>
        Effect.flatMap(own(bundleId), (path) =>
          path === null ? Effect.succeed(refused) : api.command(bundleId, argv),
        ),
      shutdownSimulators: Effect.fail(
        new CommandFailed({ command: "simctl", message: "a confined cleanup shuts down nothing" }),
      ),
    });
  };

  static readonly unavailable = (reason: string) =>
    Layer.succeed(AppControl, {
      quit: () => Effect.succeed({ _tag: "Refused", message: reason }),
      bundlePath: () => Effect.succeed(null),
      command: () => Effect.succeed({ _tag: "Refused", message: reason }),
      shutdownSimulators: Effect.fail(new CommandFailed({ command: "simctl", message: reason })),
    });
}
