import { resolve } from "node:path";
import { Duration, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { Refused } from "../errors.ts";
import { AbsolutePath, BundleId, EpochSeconds } from "../domain/primitives.ts";
import { Settings } from "../system/Settings.ts";
import {
  type AppToKeep,
  type HoldFor,
  keepApp,
  keepRepo,
  releaseApp,
  releaseRepo,
} from "../workflows/keep.ts";
import { renderKept, renderKeptApp } from "./render.ts";
import { keptAppJson, keptJson, releasedAppJson, releasedJson } from "./json.ts";
import { live } from "./layers.ts";
import { pathArgument, runAndPrint } from "./shared.ts";

const keepFlags = {
  paths: pathArgument.pipe(Argument.atLeast(0)),
  app: Flag.optional(Flag.String("app").pipe(Flag.withSchema(BundleId))).pipe(
    Flag.withDescription("Keep the app with this bundle id, such as com.figma.Desktop"),
  ),
  label: Flag.optional(Flag.String("label")).pipe(
    Flag.withDescription("With --app: the app's name, for the owner to recognise it"),
  ),
  path: Flag.optional(Flag.String("path")).pipe(
    Flag.withDescription("With --app: where the app is now"),
  ),
  origin: Flag.Literals("origin", ["Cli", "Gui"]).pipe(
    Flag.withDefault("Cli" as const),
    Flag.withDescription("Who asks: Cli or Gui"),
  ),
  for: Flag.optional(Flag.String("for")).pipe(
    Flag.withDescription('For a while, such as "30 days" (default: repos.archive_days)'),
  ),
  until: Flag.optional(Flag.Date("until")).pipe(Flag.withDescription("Until a date")),
  forever: Flag.Boolean("forever").pipe(
    Flag.withDefault(false),
    Flag.withDescription("For good; a repository's archive is deleted"),
  ),
  release: Flag.Boolean("release").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Stop keeping it"),
  ),
};

type Parsed<T> =
  T extends Flag.Flag<infer F> ? F : T extends Argument.Argument<infer G> ? G : never;
type KeepInput = { readonly [K in keyof typeof keepFlags]: Parsed<(typeof keepFlags)[K]> };

const holdOf = (input: KeepInput): Effect.Effect<HoldFor | null, Refused> => {
  if (input.forever) return Effect.succeed({ _tag: "Forever" });
  if (Option.isSome(input.until)) {
    const at = EpochSeconds.make(Math.floor(input.until.value.getTime() / 1000));
    return Effect.succeed({ _tag: "Until", at });
  }
  if (Option.isNone(input.for)) return Effect.succeed(null);
  const duration = Duration.fromInput(input.for.value as Duration.Input);
  return Option.isNone(duration)
    ? Effect.fail(new Refused({ message: `--for: not a duration such as "30 days"` }))
    : Effect.succeed({ _tag: "For", seconds: Math.floor(Duration.toSeconds(duration.value)) });
};

// By default something is kept as long as it takes to archive a repository again.
const defaultHold = (hold: HoldFor | null) =>
  Settings.useSync(
    ({ config }): HoldFor => hold ?? { _tag: "For", seconds: config.repos.archiveAge },
  );

const keepRepos = (paths: ReadonlyArray<AbsolutePath>, input: KeepInput) =>
  Effect.gen(function* () {
    const how = yield* defaultHold(yield* holdOf(input));
    return yield* Effect.forEach(paths, (path) => keepRepo(path, how, input.origin));
  });

const appOf = (bundleId: BundleId, input: KeepInput): AppToKeep => ({
  bundleId,
  label: Option.getOrNull(input.label),
  path: Option.getOrNull(Option.map(input.path, (text) => AbsolutePath.make(resolve(text)))),
});

const renderReleased = (released: ReadonlyArray<{ readonly path: string }>) =>
  released.map((one) => `Released ${one.path}.`).join("\n");

const forApp = (bundleId: BundleId, input: KeepInput) => {
  if (input.release) {
    return runAndPrint(
      releaseApp(bundleId),
      { text: (one) => `Released ${one.bundleId}.`, json: releasedAppJson },
      live({ changes: "keep" }),
    );
  }
  const kept = Effect.gen(function* () {
    const how = yield* defaultHold(yield* holdOf(input));
    return yield* keepApp(appOf(bundleId, input), how, input.origin);
  });
  return runAndPrint(kept, { text: renderKeptApp, json: keptAppJson }, live({ changes: "keep" }));
};

const forRepos = (input: KeepInput) => {
  if (input.release) {
    return runAndPrint(
      Effect.forEach(input.paths, releaseRepo),
      { text: renderReleased, json: releasedJson },
      live({ changes: "keep" }),
    );
  }
  return runAndPrint(
    keepRepos(input.paths, input),
    { text: (kept) => kept.map((one) => renderKept(one)).join("\n"), json: keptJson },
    live({ changes: "keep" }),
  );
};

const keepProgram = (input: KeepInput) => {
  if (Option.isSome(input.app)) {
    return input.paths.length > 0
      ? Effect.fail(new Refused({ message: "keep paths or --app, not both" }))
      : forApp(input.app.value, input);
  }
  if (input.paths.length === 0) {
    return Effect.fail(new Refused({ message: "name a path to keep, or --app <bundle id>" }));
  }
  return forRepos(input);
};

export const keepCommand = Command.make("keep", keepFlags, keepProgram).pipe(
  Command.withDescription(
    "Keep a repository (restoring it from its archive if needed) or, with --app, an app, for --for, --until or --forever",
  ),
);
