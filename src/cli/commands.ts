import { Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { RunRef, runIdOf } from "../domain/primitives.ts";
import { listApps } from "../workflows/apps.ts";
import { stepCategories } from "../domain/step.ts";
import { latestItems, latestMeasure, measure, volumeNow } from "../workflows/measure.ts";
import { scan } from "../workflows/scan.ts";
import { status } from "../workflows/status.ts";
import { latestRun, viewRun } from "../workflows/views.ts";
import { applyCommand } from "./apply.ts";
import { answerCommand, preflightCommand } from "./blockers.ts";
import { appIconCommand } from "./appIcon.ts";
import { emptyTrashCommand } from "./emptyTrash.ts";
import { configCommand } from "./config.ts";
import { debugCommand } from "./debug.ts";
import { ignoreCommand } from "./ignore.ts";
import { discoverCommand } from "./discover.ts";
import {
  appsJson,
  itemsJson,
  measureJson,
  reportJson,
  scanJson,
  statusJson,
  volumeJson,
} from "./json.ts";
import { prCommand } from "./pr.ts";
import { keepCommand } from "./keep.ts";
import { projectCommand } from "./project.ts";
import {
  renderApps,
  renderItems,
  renderMeasure,
  renderRun,
  renderScan,
  renderStatus,
  renderVolume,
} from "./render.ts";
import { live } from "./layers.ts";
import { cleanup, runAndPrint, scopeFlags, scopeOf } from "./shared.ts";

const scanCommand = Command.make("scan", scopeFlags, (input) =>
  Effect.gen(function* () {
    const scope = yield* scopeOf(input);
    // A scan changes nothing, not even the config revisions in the store.
    yield* runAndPrint(scan(scope), { text: renderScan, json: scanJson }, live({ sync: false }));
  }),
).pipe(Command.withDescription("Show what apply would do now; changes nothing"));

const measureCommand = Command.make(
  "measure",
  {
    latest: Flag.Boolean("latest").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Print the newest measurement without measuring again"),
    ),
    items: Flag.optional(Flag.Literals("items", stepCategories)).pipe(
      Flag.withDescription(
        "Print what makes up one category of the newest measurement, without measuring again",
      ),
    ),
    volume: Flag.Boolean("volume").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Print the volume as the system tells it now (Finder's figures), without measuring",
      ),
    ),
    progress: Flag.Boolean("progress").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Write the phases to stderr as JSON lines: a Plan, then each one's Started and Finished",
      ),
    ),
  },
  ({ latest, items, volume, progress }) => {
    if (Option.isSome(items)) {
      return runAndPrint(
        latestItems(items.value),
        { text: renderItems, json: itemsJson },
        live({ sync: false }),
      );
    }
    if (volume) {
      return runAndPrint(
        volumeNow,
        { text: renderVolume, json: volumeJson },
        live({ sync: false }),
      );
    }
    // Measuring records a measurement, and nothing else: not the config.
    return runAndPrint(
      latest ? latestMeasure : measure,
      { text: renderMeasure, json: measureJson },
      live(latest ? { sync: false } : { sync: false, progress, changes: "measure" }),
    );
  },
).pipe(
  Command.withDescription("What the disk holds by category and project, and what a run would free"),
);

const reportCommand = Command.make(
  "report",
  {
    run: Flag.optional(Flag.String("run").pipe(Flag.withSchema(RunRef))).pipe(
      Flag.withDescription("The run (r12); default: the newest"),
    ),
  },
  ({ run }) =>
    // Before the first run: null with --json, a sentence without.
    runAndPrint(
      Option.isSome(run) ? viewRun(runIdOf(run.value)) : latestRun,
      {
        text: (view) => (view === null ? "There are no runs yet." : renderRun(view)),
        json: reportJson,
      },
      live(),
    ),
).pipe(Command.withDescription("Show a run: its status, steps and unused apps"));

const statusCommand = Command.make("status", {}, () =>
  runAndPrint(status, { text: renderStatus, json: statusJson }, live()),
).pipe(Command.withDescription("Whether a cleanup runs now, and what the newest run waits for"));

const appsCommand = Command.make("apps", {}, () =>
  runAndPrint(listApps, { text: renderApps, json: appsJson }, live()),
).pipe(
  Command.withDescription("Every installed app with its size, last use and whether it is kept"),
);

export const app = cleanup.pipe(
  Command.withSubcommands([
    scanCommand,
    applyCommand,
    keepCommand,
    reportCommand,
    statusCommand,
    appsCommand,
    measureCommand,
    projectCommand,
    configCommand,
    discoverCommand,
    preflightCommand,
    answerCommand,
    ignoreCommand,
    appIconCommand,
    prCommand,
    debugCommand,
    emptyTrashCommand,
  ]),
);
