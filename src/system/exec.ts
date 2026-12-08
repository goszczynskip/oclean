// Only the system services call this; everything else talks to those services.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import { CommandFailed } from "../errors.ts";
import { earlyPlace } from "./Place.ts";

const execFileAsync = promisify(execFile);

export interface Limits {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
}

export const quick: Limits = { timeoutMs: 60_000, maxOutputBytes: 64 * 1024 * 1024 };
export const slow: Limits = { timeoutMs: 60 * 60_000, maxOutputBytes: 16 * 1024 * 1024 };

const failureText = (cause: unknown): string => {
  const { stderr } = cause as { readonly stderr?: unknown };
  return String(typeof stderr === "string" && stderr !== "" ? stderr : cause).trim();
};

const place = earlyPlace();

// A confined program's tools (Place.ts) see its home and nothing of the
// owner's tool settings (PNPM_HOME, NVM_DIR, their PATH), so they answer for
// the confined home; the XDG folders stay, as the OpenCode instance that
// started it set them (`opencode api` reaches that instance).
const CONFINED_KEPT = /^(TMPDIR|LANG|LC_ALL|USER|LOGNAME|SHELL|XDG_[A-Z_]+)$/;

const inherited = place.confined
  ? Object.fromEntries(Object.entries(process.env).filter(([name]) => CONFINED_KEPT.test(name)))
  : process.env;

// Scheduled runs start with a minimal PATH; OpenCode and Homebrew's tools
// (zstd, gh) live here.
const searchPath = [
  join(homedir(), ".opencode/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  place.confined ? "/usr/bin:/bin:/usr/sbin:/sbin" : (process.env["PATH"] ?? "/usr/bin:/bin"),
];

export const env: NodeJS.ProcessEnv = {
  ...inherited,
  HOME: place.home,
  PATH: searchPath.join(":"),
  // Read-only git: `git status` would otherwise rewrite .git/index and make the
  // repository look recently used.
  GIT_OPTIONAL_LOCKS: "0",
  // Git that talks to a remote (ls-remote, push --delete) fails at once when
  // it needs credentials, rather than waiting for an answer nobody gives:
  // neither git nor Git Credential Manager may ask.
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
};

// `cwd` is for tools that read where they run, such as `gh`.
export const exec = (
  command: string,
  args: ReadonlyArray<string>,
  limits: Limits = quick,
  cwd?: string,
): Effect.Effect<string, CommandFailed> =>
  Effect.tryPromise({
    try: (signal) =>
      execFileAsync(command, [...args], {
        signal,
        env,
        ...(cwd === undefined ? {} : { cwd }),
        timeout: limits.timeoutMs,
        maxBuffer: limits.maxOutputBytes,
      }),
    catch: (cause) =>
      new CommandFailed({ command: [command, ...args].join(" "), message: failureText(cause) }),
  }).pipe(Effect.map(({ stdout }) => stdout));

// What a tool printed when it ran to its end, whether or not it said all was
// well: `du` exits 1 when one file inside could not be read, after printing
// the sizes of everything it could. Fails only when it could not run or was
// stopped (a time limit, too much output, a signal).
export const execOutput = (
  command: string,
  args: ReadonlyArray<string>,
  limits: Limits = quick,
): Effect.Effect<{ readonly stdout: string; readonly complete: boolean }, CommandFailed> =>
  Effect.tryPromise({
    try: (signal) =>
      execFileAsync(command, [...args], {
        signal,
        env,
        timeout: limits.timeoutMs,
        maxBuffer: limits.maxOutputBytes,
      }).then(
        ({ stdout }) => ({ stdout, complete: true }),
        (cause: unknown) => {
          const { code, stdout } = cause as { readonly code?: unknown; readonly stdout?: unknown };
          if (typeof code === "number" && typeof stdout === "string") {
            return { stdout, complete: false };
          }
          throw cause;
        },
      ),
    catch: (cause) =>
      new CommandFailed({ command: [command, ...args].join(" "), message: failureText(cause) }),
  });

// How a tool ended, never a failure: what it printed and its exit code, or
// that it ran out of time, or that it could not run. For probes that must
// tell "no" from "could not tell" (lsof exits 1 when nothing is open).
export type Outcome =
  | {
      readonly _tag: "Exited";
      readonly code: number;
      readonly stdout: string;
      // What it said on stderr; absent where nobody kept it (a test's answer).
      readonly stderr?: string;
    }
  | { readonly _tag: "TimedOut" }
  | { readonly _tag: "Failed"; readonly message: string };

const outcomeOf = (cause: unknown): Outcome => {
  const { code, stdout, stderr, killed, signal } = cause as {
    readonly code?: unknown;
    readonly stdout?: unknown;
    readonly stderr?: unknown;
    readonly killed?: unknown;
    readonly signal?: unknown;
  };
  if (killed === true || signal === "SIGTERM") return { _tag: "TimedOut" };
  if (typeof code === "number" && typeof stdout === "string") {
    return { _tag: "Exited", code, stdout, stderr: typeof stderr === "string" ? stderr : "" };
  }
  return { _tag: "Failed", message: failureText(cause) };
};

export const execOutcome = (
  command: string,
  args: ReadonlyArray<string>,
  limits: Limits = quick,
): Effect.Effect<Outcome> =>
  Effect.promise(() =>
    execFileAsync(command, [...args], {
      env,
      timeout: limits.timeoutMs,
      maxBuffer: limits.maxOutputBytes,
    }).then(
      ({ stdout, stderr }): Outcome => ({ _tag: "Exited", code: 0, stdout, stderr }),
      outcomeOf,
    ),
  );

// The same, with `input` written to the tool's standard input (a plist for
// `plutil … -`).
export const execWithInput = (
  command: string,
  args: ReadonlyArray<string>,
  input: string,
  limits: Limits = quick,
): Effect.Effect<string, CommandFailed> =>
  Effect.tryPromise({
    try: (signal) => {
      const running = execFileAsync(command, [...args], {
        signal,
        env,
        timeout: limits.timeoutMs,
        maxBuffer: limits.maxOutputBytes,
      });
      running.child.stdin?.end(input);
      return running;
    },
    catch: (cause) =>
      new CommandFailed({ command: [command, ...args].join(" "), message: failureText(cause) }),
  }).pipe(Effect.map(({ stdout }) => stdout));
