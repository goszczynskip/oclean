// Options in opencode.json(c):
//   node   the Node 24+ binary that runs the CLI (default: `node` on PATH)
//   cli    the CLI's entry (default: the one in this package); another oclean version is refused
//   config the config file (default: the CLI's own default), watched for edits
//   home, state, readOnly  where the CLI works (cli.ts PlaceOptions)
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Plugin } from "@opencode/plugin/effect";
import type { RpcCallContext, RpcHandlers } from "@opencode/plugin/effect/rpc";
import { Data, Effect, Schema, type Scope } from "effect";
import {
  type CliOptions,
  cliOptions,
  failed,
  homeOf,
  logsDirOf,
  runCli,
  stateDirOf,
  writable,
} from "./cli.ts";
import { cleanupCommand, startRun, status } from "./server/runs.ts";
import { automationPorts, readSchedule, writeSchedule } from "./server/schedule.ts";
import { makeJobs } from "./server/jobs.ts";
import { registerSkill } from "./server/skill.ts";
import {
  AppIconsJson,
  AppsJson,
  ConfigJson,
  DiscoverJson,
  KeepListJson,
} from "../../src/contract/config.ts";
import {
  AnsweredJson,
  PreflightJson,
  ProjectJson,
  RunJson,
  ScanJson,
} from "../../src/contract/run.ts";
import { MacCleanup, type Selection } from "./rpc.ts";
import { decide, emptyRunTrash, latestOrNamed } from "./server/decisions.ts";
import { type CleanPorts, cleanFromMeasure, selectionArgs } from "./server/clean.ts";
import { appIcons } from "./server/appIcons.ts";
import { registerReviewModel } from "./server/reviewModel.ts";
import { registerTools } from "./server/tools.ts";
import { cleanCommand, prPorts } from "./server/prCommands.ts";
import { makePrStatusCache } from "./server/prStatusCache.ts";
import { openHome } from "./server/home.ts";
import { latestItems, latestMeasure, measureNow, volumeNow } from "./server/measure.ts";
import { makeMeasureJob } from "./server/measureJob.ts";
import { changedTimestamps, type ConfigWatch, watchConfig } from "./server/watch.ts";
import { remember } from "./remember.ts";
import { installDiagnostics, logFailure, logWindowError, pluginLog } from "./diagnostics.ts";
import { keptOwnersOf, previewOf, runViewOf } from "./views.ts";

// What `apply` would do with a draft: the CLI scans with the draft written to a
// temporary file, so the owner sees the effect of a change before saving it.
const preview = (options: CliOptions, config: unknown) =>
  Effect.acquireUseRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "mac-cleanup-"))),
    (dir) =>
      Effect.gen(function* () {
        const file = join(dir, "config.json");
        yield* Effect.promise(() => writeFile(file, JSON.stringify(config)));
        return yield* runCli({ ...options, config: file }, ["scan"], ScanJson);
      }),
    (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
  ).pipe(Effect.map(previewOf));

class RegisterFailed extends Data.TaggedError("RegisterFailed")<{ readonly message: string }> {}

// Every method fails the same way: with the CLI's reason.
type CallContext = RpcCallContext<(typeof MacCleanup)["methods"]["config"]>;
const failing = (context: CallContext) =>
  Effect.mapError((error: { readonly message: string }) =>
    context.error("failed", error.message, { message: error.message }),
  );

// Jobs run in the plugin's scope: past the request that started them (and
// its 60 s timeout, see server/jobs.ts), and no longer than the plugin.
const inScope =
  (scope: Scope.Scope) =>
  <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.forkIn(effect, scope);

const slow = (options: CliOptions, scope: Scope.Scope) =>
  Effect.gen(function* () {
    const jobs = makeJobs(inScope(scope));
    return {
      jobs,
      discover: yield* remember(runCli(options, ["discover"], DiscoverJson)),
      apps: yield* remember(runCli(options, ["apps"], AppsJson)),
      prStatus: makePrStatusCache(jobs),
      icons: appIcons((paths) => runCli(options, ["app-icon", ...paths], AppIconsJson)),
      measure: makeMeasureJob(
        { latest: latestMeasure(options), measure: (onEvent) => measureNow(options, onEvent) },
        inScope(scope),
      ),
    };
  });

type Slow = Effect.Success<ReturnType<typeof slow>>;

// The `decide` RPC's job and the clean flow's are one: same key, same work.
// Every job that acts on a run is keyed `act:<run>:`, so an abort stops it.
const actingKey = (run: string) => `act:${run}:`;

const decideJob =
  (options: CliOptions, remembered: Slow) => (input: Parameters<typeof decide>[1]) =>
    remembered.jobs.start(
      `${actingKey(input.run)}${JSON.stringify(input)}`,
      decide(options, input),
    );

// Continue the run's decided steps (a paused run resumes).
const continueJob = (options: CliOptions, remembered: Slow, run: string) =>
  decideJob(options, remembered)({ run, decisions: [], discardChanges: false, hold: false });

const answerArgs = (input: {
  readonly run: string | null;
  readonly ask: string;
  readonly option: string;
}) => [
  "answer",
  ...(input.run === null ? [] : ["--run", input.run]),
  "--ask",
  input.ask,
  "--option",
  input.option,
];

const cleanPorts = (options: CliOptions, remembered: Slow): CleanPorts => ({
  cli: (args) => runCli(options, args, Schema.Unknown),
  decide: decideJob(options, remembered),
});

type KeepAppInput = Parameters<RpcHandlers<typeof MacCleanup>["keepApp"]>[0];

const preflightArgs = (input: { readonly snapshot: number; readonly select: Selection }) => [
  "preflight",
  "--from-measure",
  String(input.snapshot),
  ...selectionArgs(input.select),
];

// `keep --app` with what the GUI knows of the app, from the GUI, for good or
// for some days (else the CLI's default).
const keepAppArgs = (input: KeepAppInput) => [
  "keep",
  "--app",
  input.bundleId,
  ...(input.label === null ? [] : ["--label", input.label]),
  ...(input.path === null ? [] : ["--path", input.path]),
  "--origin",
  "Gui",
  ...(input.forever === true ? ["--forever"] : []),
  ...(input.forever !== true && input.days !== undefined ? ["--for", `${input.days} days`] : []),
];

const done = Effect.as({ ok: true });

// A run's view and decisions, the clean flow, and a merged pull request's.
const runHandlers = (ctx: Plugin.Context, options: CliOptions, remembered: Slow) =>
  ({
    run: ({ run }, context) => latestOrNamed(options, run).pipe(failing(context)),
    decide: decideJob(options, remembered),
    cleanFromMeasure: (input) =>
      remembered.jobs.start(
        `cleanFromMeasure:${JSON.stringify(input)}`,
        cleanFromMeasure(cleanPorts(options, remembered), input),
      ),
    prStatus: ({ sessionID }, context) =>
      remembered.prStatus.status(prPorts(ctx, options), sessionID).pipe(failing(context)),
    cleanPreflight: (input, context) =>
      runCli(options, preflightArgs(input), PreflightJson).pipe(failing(context)),
    listAsks: ({ run }, context) =>
      latestOrNamed(options, run).pipe(
        Effect.map((view) => ({ asks: view?.asks ?? [] })),
        failing(context),
      ),
    answerAsk: (input) =>
      remembered.jobs.start(
        `answer:${JSON.stringify(input)}`,
        runCli(options, answerArgs(input), AnsweredJson, "Acting").pipe(
          Effect.map((said) => ({
            message: said.message,
            run: said.run === null ? null : runViewOf(said.run),
            ...(said.apps === undefined ? {} : { apps: said.apps }),
          })),
        ),
      ),
    emptyRunTrash: ({ run }, context) => emptyRunTrash(options, run).pipe(failing(context)),
    pauseRun: ({ run }, context) =>
      runCli(options, ["apply", "--pause", run], RunJson).pipe(
        Effect.map(runViewOf),
        failing(context),
      ),
    resumeRun: ({ run }) => continueJob(options, remembered, run),
    cleanSession: ({ sessionID, fingerprint }) =>
      remembered.jobs.start(
        `clean:${sessionID}`,
        remembered.prStatus.clean(prPorts(ctx, options), sessionID, fingerprint),
      ),
  }) satisfies Partial<RpcHandlers<typeof MacCleanup>>;

// The owners the config ignores, app icons, and what went wrong in the window.
const ownerHandlers = (options: CliOptions, remembered: Slow) =>
  ({
    ignoreOwner: ({ key }, context) =>
      runCli(options, ["ignore", "--add", key], KeepListJson).pipe(
        Effect.map(keptOwnersOf),
        failing(context),
      ),
    unignoreOwner: ({ key }, context) =>
      runCli(options, ["ignore", "--remove", key], KeepListJson).pipe(
        Effect.map(keptOwnersOf),
        failing(context),
      ),
    listKept: (_, context) =>
      runCli(options, ["ignore"], KeepListJson).pipe(Effect.map(keptOwnersOf), failing(context)),
    appIcons: ({ bundlePaths }, context) => remembered.icons(bundlePaths).pipe(failing(context)),
    reportError: (error) => Effect.sync(() => logWindowError(error)).pipe(done),
  }) satisfies Partial<RpcHandlers<typeof MacCleanup>>;

const handlers = (
  ctx: Plugin.Context,
  options: CliOptions,
  remembered: Slow,
  watched: ConfigWatch,
): RpcHandlers<typeof MacCleanup> => ({
  config: (_, context) =>
    runCli(options, ["config"], ConfigJson).pipe(
      Effect.map((out) => ({ ...out, home: homeOf(options) })),
      failing(context),
    ),
  discover: ({ refresh }) =>
    remembered.jobs.start(
      "discover",
      remembered.discover
        .load(refresh)
        .pipe(Effect.map((out) => ({ candidates: out.value, cached: out.cached }))),
    ),
  apps: ({ refresh }) =>
    remembered.jobs.start(
      "apps",
      remembered.apps
        .load(refresh)
        .pipe(Effect.map((out) => ({ apps: out.value, cached: out.cached }))),
    ),
  job: ({ id }) => remembered.jobs.view(id),
  remembered: () =>
    Effect.all({ candidates: remembered.discover.peek, apps: remembered.apps.peek }),
  changed: () => changedTimestamps(stateDirOf(options), watched.path, watched.changedAt()),
  status: (_, context) => status(options).pipe(failing(context)),
  start: ({ parent, scope }, context) =>
    startRun(ctx, options, parent, scope).pipe(failing(context)),
  measure: (_, context) => latestMeasure(options).pipe(failing(context)),
  measureItems: ({ category }, context) => latestItems(options, category).pipe(failing(context)),
  volume: () => volumeNow(options),
  measureStart: () => remembered.measure.start,
  measureJob: () => remembered.measure.state,
  openHome: (_, context) => openHome(ctx, options).pipe(failing(context)),
  project: ({ path }) =>
    remembered.jobs.start(`project:${path}`, runCli(options, ["project", path], ProjectJson)),
  preview: ({ config }) =>
    remembered.jobs.start(`preview:${JSON.stringify(config)}`, preview(options, config)),
  save: ({ config }, context) =>
    runCli(options, ["config", "--set", JSON.stringify(config)], ConfigJson).pipe(
      Effect.flatMap(({ path, revision }) =>
        revision === null
          ? Effect.fail(failed(`${path}: saved, but no revision was recorded`))
          : Effect.succeed({ path, revision }),
      ),
      failing(context),
    ),
  keep: ({ run, paths, hold }, context) =>
    runCli(
      options,
      ["keep", ...paths, ...(hold === "forever" ? ["--forever"] : ["--for", hold])],
      Schema.Unknown,
    ).pipe(Effect.andThen(latestOrNamed(options, run)), failing(context)),
  keepApp: (input, context) =>
    runCli(options, keepAppArgs(input), Schema.Unknown).pipe(done, failing(context)),
  releaseApp: ({ bundleId }, context) =>
    runCli(options, ["keep", "--app", bundleId, "--release"], Schema.Unknown).pipe(
      done,
      failing(context),
    ),
  abort: ({ run }, context) =>
    remembered.jobs
      .stop(actingKey(run))
      .pipe(
        Effect.andThen(runCli(options, ["apply", "--abort", run], RunJson)),
        Effect.map(runViewOf),
        failing(context),
      ),
  schedule: ({ kind }, context) => readSchedule(automationPorts(ctx), kind).pipe(failing(context)),
  setSchedule: ({ kind, enabled, time }, context) =>
    writable(options, "scheduling")
      .pipe(Effect.andThen(writeSchedule(automationPorts(ctx), options, kind, { enabled, time })))
      .pipe(failing(context)),
  ...runHandlers(ctx, options, remembered),
  ...ownerHandlers(options, remembered),
});

export default Plugin.define({
  id: "mac-cleanup",
  effect: (ctx) =>
    Effect.gen(function* () {
      const options = yield* Effect.orDie(cliOptions(ctx.options));
      installDiagnostics(logsDirOf(options));
      pluginLog({
        severity: "Info",
        message: "plugin started",
        attributes: { node: options.node, cli: options.main, config: options.config ?? null },
      });
      const scope = yield* Effect.scope;
      const remembered = yield* slow(options, scope);
      const watched = yield* watchConfig(options);
      yield* cleanupCommand(ctx, options);
      yield* cleanCommand(ctx, options);
      yield* registerSkill(ctx, options);
      yield* registerTools(ctx, options);
      yield* registerReviewModel(ctx);
      yield* Effect.orDie(
        Effect.mapError(
          // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the SDK types register's failure as unknown; it is named right here.
          ctx.rpc.register(MacCleanup, handlers(ctx, options, remembered, watched)),
          (cause) => new RegisterFailed({ message: String(cause) }),
        ),
      );
    }).pipe(Effect.tapCause((cause) => logFailure("the plugin did not start", cause))),
});
