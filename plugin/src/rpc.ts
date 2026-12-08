// The window imports this file, so everything it reaches is pure Schema: no Node.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Rpc } from "@opencode/plugin/rpc";
import { Schema } from "effect";
import { MergedPr, PrCleanedJson, PrStep as CliPrStep } from "../../src/contract/pr.ts";
import { ConfigJson } from "../../src/contract/config.ts";
import { ItemsJson } from "../../src/contract/measure.ts";
import { KeptOwner, RunView } from "./views.ts";
import { JobView, MeasureJobState, Schedule, ScheduleKind, ScheduleView } from "./jobs.ts";
import {
  AppView,
  Asks,
  Candidate,
  Config,
  Decision,
  MeasureView,
  RunScope,
  Selection,
  Status,
  StepCategory,
  VolumeNow,
  WindowError,
  wire,
} from "./wire.ts";

export * from "./wire.ts";
export * from "./jobs.ts";
export { Answered, KeptOwner, Preview, RunView, StepOutcomeView, StepView } from "./views.ts";

// App bundles' icons as 64 px PNGs, base64; png null for an app with none.
export const AppIcons = Schema.Array(
  Schema.Struct({ bundlePath: Schema.String, png: Schema.NullOr(Schema.String) }),
);
export type AppIcons = typeof AppIcons.Type;

// A session's merged pull request: what cleaning it up would remove (the
// CLI's `pr`), and what cleaning did, with where the session moved.
export const PrPreviewSchema = wire(MergedPr);
export type PrPreview = typeof PrPreviewSchema.Type;
export const PrStepSchema = wire(CliPrStep);
export type PrStep = typeof PrStepSchema.Type;
export type PrRef = PrPreview["pr"];

export const CleanResultSchema = wire(
  Schema.Struct({
    ...PrCleanedJson.fields,
    movedTo: Schema.NullOr(Schema.String),
  }),
);
export type CleanResult = typeof CleanResultSchema.Type;

// What the Disk panel's Clean started: the run of the owner's choice from the
// measurement (every step decided for the Trash, nothing else in it), the
// refs of its steps, and the job that acts on them (the window polls it, and
// the run, for each step's state).
export const CleanStarted = Schema.Struct({
  run: RunView,
  selected: Schema.Array(Schema.String),
  job: JobView,
});
export type CleanStarted = typeof CleanStarted.Type;

// Every method answers within a second or two: the desktop app gives up on a
// request after 60 s, and interrupts the work in it. Work that may take
// longer (scans, decisions, cleaning, measuring) is a job of the server part:
// those methods answer with the job (JobView), done or running, and the
// window polls `job` with its id; `measureStart` is the measuring job.
// The GUI's client takes Standard Schema; the server part takes it too, so the
// contract is written once.
const std = <S extends Schema.Codec<unknown, unknown>>(schema: S) =>
  Schema.toStandardSchemaV1(schema);

const nothing = std(Schema.Struct({}));
// Slow answers are remembered by the server part; `refresh` asks again.
const refreshable = std(Schema.Struct({ refresh: Schema.Boolean }));
const failed = { failed: std(Schema.Struct({ message: Schema.String })) };
const job = std(JobView);
const ok = std(Schema.Struct({ ok: Schema.Boolean }));
const runRef = std(Schema.Struct({ run: Schema.String }));
// Something done to one run, answered with the run as it is then.
const onRun = { input: runRef, output: std(RunView), errors: failed };

export const MacCleanup = Rpc.define({
  id: "mac-cleanup",
  methods: {
    config: {
      input: nothing,
      output: std(
        Schema.Struct({
          path: Schema.String,
          home: Schema.String,
          config: Schema.NullOr(Config),
          // The config revision the store recorded; null without a config.
          revision: Schema.NullOr(wire(ConfigJson.fields.revision)),
        }),
      ),
      errors: failed,
    },
    // What the server part remembers of the folders and apps; null for what
    // nobody asked for yet. Runs nothing: listing them is the owner's click.
    remembered: {
      input: nothing,
      output: std(
        Schema.Struct({
          candidates: Schema.NullOr(Schema.Array(Candidate)),
          apps: Schema.NullOr(Schema.Array(AppView)),
        }),
      ),
      errors: failed,
    },
    // Jobs whose value is DiscoverAnswer and AppsAnswer: a walk of the home
    // folder, and every app with its size (measured once per app version).
    discover: { input: refreshable, output: job, errors: failed },
    apps: { input: refreshable, output: job, errors: failed },
    // Where a job is; null once it was forgotten. Cheap, for polling.
    job: {
      input: std(Schema.Struct({ id: Schema.String })),
      output: std(Schema.NullOr(JobView)),
      errors: failed,
    },
    // When the CLI last wrote its database or config.json changed (`at`), and
    // when config.json alone did (`configAt`); cheap, for live views to poll.
    changed: {
      input: nothing,
      output: std(Schema.Struct({ at: Schema.Finite, configAt: Schema.Finite })),
      errors: failed,
    },
    // Null without a config: nothing has run, and nothing can.
    status: {
      input: nothing,
      output: std(Schema.NullOr(Status)),
      errors: failed,
    },
    // Starts a new run in a new session (under `parent`, when started from one)
    // and returns the session at once; the run reports there.
    // `scope` limits the run to a project or a worktree; everything without it.
    start: {
      input: std(
        Schema.Struct({
          parent: Schema.NullOr(Schema.String),
          scope: Schema.optionalKey(RunScope),
        }),
      ),
      output: std(Schema.Struct({ session: Schema.String })),
      errors: failed,
    },
    // Keeps repositories for a while or for good, which withdraws their waiting
    // steps; after a while a later run proposes them again. Returns the run.
    keep: {
      input: std(
        Schema.Struct({
          run: Schema.String,
          paths: Schema.Array(Schema.String),
          hold: Schema.Literals(["30 days", "90 days", "forever"]),
        }),
      ),
      output: std(Schema.NullOr(RunView)),
      errors: failed,
    },
    // Closes the run without deciding: what waits leaves it, nothing is
    // removed, and the next run proposes it again. A run being acted on is
    // stopped first (the step being removed ends as interrupted).
    abort: {
      input: runRef,
      output: std(RunView),
      errors: failed,
    },
    schedule: {
      input: std(Schema.Struct({ kind: ScheduleKind })),
      output: std(ScheduleView),
      errors: failed,
    },
    // Only the owner's switch calls it; nothing switches a schedule on.
    setSchedule: {
      input: std(Schema.Struct({ kind: ScheduleKind, ...Schedule.fields })),
      output: std(ScheduleView),
      errors: failed,
    },
    // A job whose value is a Preview.
    preview: {
      input: std(Schema.Struct({ config: Config })),
      output: job,
      errors: failed,
    },
    save: {
      input: std(Schema.Struct({ config: Config })),
      output: std(Schema.Struct({ path: Schema.String, revision: Schema.Finite })),
      errors: failed,
    },
    // Keeps an app, by bundle id, for good or for `days`: a hold in the
    // database, not config.json. Withdraws its waiting step, if any.
    keepApp: {
      input: std(
        Schema.Struct({
          bundleId: Schema.String,
          label: Schema.NullOr(Schema.String),
          path: Schema.NullOr(Schema.String),
          forever: Schema.optionalKey(Schema.Boolean),
          days: Schema.optionalKey(Schema.Finite),
        }),
      ),
      output: ok,
      errors: failed,
    },
    // Ignores an owner, by its item key (`<driver>/<key>`, as measureItems keys it): keeps it for
    // good in its driver's keep list in config.json (apps.keep by bundle id, repos.keep by path,
    // docker.keep by key: src/domain/keepList.ts), written the way `save` writes it. Its removal is
    // never planned again. Answers every keep list, as listKept.
    ignoreOwner: {
      input: std(Schema.Struct({ key: Schema.String })),
      output: std(Schema.Array(KeptOwner)),
      errors: failed,
    },
    // Takes the owner's entry out of its keep list; answers every keep list.
    unignoreOwner: {
      input: std(Schema.Struct({ key: Schema.String })),
      output: std(Schema.Array(KeptOwner)),
      errors: failed,
    },
    // Every keep list's entries as config.json has them, each with its item key, what the newest
    // measurement calls it, where its item is, and why it is kept.
    listKept: {
      input: nothing,
      output: std(Schema.Array(KeptOwner)),
      errors: failed,
    },
    // The icons of app bundles, in one CLI call for those not cached; png
    // null for a bundle the newest measurement does not know, or one with no
    // icon file; a bundle that is not there is left out. Cached by path and
    // last change; cached ones answer at once.
    appIcons: {
      input: std(Schema.Struct({ bundlePaths: Schema.Array(Schema.String) })),
      output: std(AppIcons),
      errors: failed,
    },
    // Releases an app's hold; config.json's apps.keep is not touched.
    releaseApp: {
      input: std(Schema.Struct({ bundleId: Schema.String })),
      output: ok,
      errors: failed,
    },
    // The newest stored measurement of the disk, by category and project;
    // null before the first. Never measures, and runs no tool.
    measure: {
      input: nothing,
      output: std(Schema.NullOr(MeasureView)),
      errors: failed,
    },
    // What makes up one category of the newest measurement, the largest
    // first; null before the first. A database read: never measures.
    measureItems: {
      input: std(Schema.Struct({ category: StepCategory })),
      output: std(wire(ItemsJson)),
      errors: failed,
    },
    // The volume as the CLI reads it now (Finder's figures, as a measurement
    // records them): free space before any measurement. Read-only.
    volume: {
      input: nothing,
      output: std(Schema.NullOr(VolumeNow)),
      errors: failed,
    },
    // Starts measuring (read-only; the engine's survey among others) as a job of
    // the server part, unless one is going; returns the job either way. Only
    // an owner's click or command calls it.
    measureStart: {
      input: nothing,
      output: std(MeasureJobState),
      errors: failed,
    },
    // Where the measuring job is; cheap, for the window to poll.
    measureJob: {
      input: nothing,
      output: std(MeasureJobState),
      errors: failed,
    },
    // The session the Disk panel opens in when none is on screen: the newest
    // run's, else the plugin's own home session, created once.
    openHome: {
      input: nothing,
      output: std(Schema.Struct({ session: Schema.String })),
      errors: failed,
    },
    // One project (the repository that holds `path`, with its worktrees): its
    // bytes, what a run over it would propose now, and what is kept. Measured
    // and planned when asked; changes nothing. A job whose value is the CLI's
    // ProjectJson.
    project: {
      input: std(Schema.Struct({ path: Schema.String })),
      output: job,
      errors: failed,
    },
    run: {
      input: std(Schema.Struct({ run: Schema.NullOr(Schema.String) })),
      output: std(Schema.NullOr(RunView)),
      errors: failed,
    },
    // Records decisions on steps of the open run (null takes one back); unless
    // held, then acts on every decided step. Undecided steps keep waiting.
    // A job whose value is the RunView.
    decide: {
      input: std(
        Schema.Struct({
          run: Schema.String,
          decisions: Schema.Array(
            Schema.Struct({ step: Schema.String, decision: Schema.NullOr(Decision) }),
          ),
          discardChanges: Schema.Boolean,
          hold: Schema.Boolean,
          // Steps (refs) the owner confirmed remove something for good;
          // absent: none.
          confirmDestructive: Schema.optionalKey(Schema.Array(Schema.String)),
        }),
      ),
      output: job,
      errors: failed,
    },
    // The session's worktree, when its pull request was merged: what
    // cleaning up would remove. Null otherwise, and until the first look,
    // which runs as a job: this answers at once with what is known.
    prStatus: {
      input: std(Schema.Struct({ sessionID: Schema.String })),
      output: std(Schema.NullOr(PrPreviewSchema)),
      errors: failed,
    },
    // The Disk panel's Clean: a run of exactly the actions the owner chose
    // in this measurement, nothing surveyed again; refused when the
    // measurement is too old, from another config or machine. A job whose
    // value is a CleanStarted: the run, decided and acting.
    cleanFromMeasure: {
      input: std(
        Schema.Struct({
          snapshot: Schema.Finite,
          // Actions by id ("<id>" or { action }), and owners' or nodes'
          // stops ({ owner, stop }, { owner, node, stop }): the CLI expands
          // each stop into its actions (one definition) and drops what a
          // chosen whole removal subsumes.
          select: Selection,
          // Of the actions the selection stands for, those the owner
          // confirmed remove something for good (by id), or true for every
          // one that does; one not confirmed waits and the run asks.
          confirmDestructive: Schema.Union([Schema.Boolean, Schema.Array(Schema.String)]),
          discardChanges: Schema.optionalKey(Schema.Boolean),
        }),
      ),
      output: job,
      errors: failed,
    },
    // What the actions chosen in this measurement would ask before they act
    // (an app running, a simulator booted), as the run's asks are shaped;
    // reads the process table and the booted simulators once, changes
    // nothing, answers within a couple of seconds.
    cleanPreflight: {
      input: std(Schema.Struct({ snapshot: Schema.Finite, select: Selection })),
      output: std(Asks),
      errors: failed,
    },
    // What the run asks now (also in its RunView); cheap, for polling.
    listAsks: {
      input: runRef,
      output: std(Asks),
      errors: failed,
    },
    // The owner's answer to an ask (run null: a preflight's, where only
    // resolving a blocker means anything). Resolving quits the app as its
    // Quit menu does (it may ask to save; waited for up to a minute, never
    // forced) or shuts the simulators down, then its steps try again in the
    // same run; the other groups go on meanwhile. A job whose value is an
    // Answered.
    answerAsk: {
      input: std(
        Schema.Struct({
          run: Schema.NullOr(Schema.String),
          ask: Schema.String,
          option: Schema.String,
        }),
      ),
      output: job,
      errors: failed,
    },
    // Deletes what the run put in the Trash and is there still, nothing else (`empty-trash`).
    emptyRunTrash: onRun,
    // No step of the run starts until it is resumed; the running ones finish.
    pauseRun: onRun,
    // Continues a paused run, or one whose process was stopped
    // (RunView.resumable). A job whose value is the RunView, as `decide`'s.
    resumeRun: {
      input: runRef,
      output: job,
      errors: failed,
    },
    // Cleans up exactly what the preview with this fingerprint showed, then
    // moves the session to the main repository; a changed plan is refused.
    // A job whose value is a CleanResult.
    cleanSession: {
      input: std(Schema.Struct({ sessionID: Schema.String, fingerprint: Schema.String })),
      output: job,
      errors: failed,
    },
    // A window error, kept in the local diagnostics (plugin/src/diagnostics.ts); never sent on.
    reportError: { input: std(WindowError), output: ok, errors: failed },
  },
  events: {},
});

// The values of the jobs above, for the window to decode.
export const DiscoverAnswer = Schema.Struct({
  candidates: Schema.Array(Candidate),
  cached: Schema.Boolean,
});
export const AppsAnswer = Schema.Struct({ apps: Schema.Array(AppView), cached: Schema.Boolean });
