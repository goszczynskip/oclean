// The contract between the CLI and the plugin: what the CLI prints with --json
// decodes with the same schemas (src/contract) into the views the GUI shows.
import assert from "node:assert/strict";
import { losesChanges } from "../plugin/src/gui/reviewModel.ts";
import { groupSteps } from "../plugin/src/gui/stepTree.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, test } from "vitest";
import { type CliFailed, cliOptions, runCli } from "../plugin/src/cli.ts";
import { latestOrNamed } from "../plugin/src/server/decisions.ts";
import { latestMeasure, volumeNow } from "../plugin/src/server/measure.ts";
import { status } from "../plugin/src/server/runs.ts";
import { ExitCode } from "../src/contract/commandLine.ts";
import { ALL } from "../src/domain/records.ts";
import { runJson, scanJson } from "../src/cli/json.ts";
import { Effect, Result, Schema } from "effect";
import { RunJson, ScanJson, StatusJson } from "../src/contract/run.ts";
import { AbsolutePath, MeasureSnapshotId } from "../src/domain/primitives.ts";
import { applyFromMeasure } from "../src/workflows/fromMeasure.ts";
import { measure } from "../src/workflows/measure.ts";
import { fakeDriver } from "./support/drivers.ts";
import { applyNew, type Report } from "../src/workflows/apply.ts";

const quiet: Report = { _tag: "Quiet" };
import { scan } from "../src/workflows/scan.ts";
import { viewRun } from "../src/workflows/views.ts";
import { previewOf, runViewOf } from "../plugin/src/views.ts";

const decodeRunOutput = Schema.decodeUnknownSync(RunJson);
const decodeScanOutput = Schema.decodeUnknownSync(ScanJson);

import { appFootprintDriver } from "../src/engine/drivers/appFootprint/driver.ts";
import { bundle } from "./support/appFootprint.ts";
import { HOME, measured } from "./support/constants.ts";
import { passingProbes } from "./support/engine.ts";
import { MACHINE, configFile, makeWorld, START, WORKSPACE } from "./support/world.ts";
import { overTheWire } from "./support/wire.ts";

// What crosses the process boundary: text.
test("a run as the CLI prints it is the run the GUI shows", async () => {
  const env = await makeWorld();
  env.world.add(`${WORKSPACE}/old`, 120, START);
  env.world.add(`${WORKSPACE}/main`, 1, START);
  env.world.add(`${WORKSPACE}/main-wt`, 45, START, {
    main: `${WORKSPACE}/main`,
    branch: "feat",
    dirty: true,
  });
  const view = await env.run(applyNew(ALL, quiet));
  await env.dispose();
  const decoded = decodeRunOutput(overTheWire(runJson(view)));
  const shown = runViewOf(decoded);
  assert.equal(shown.ref, "r1");
  assert.equal(shown.status, "AwaitingConsent");
  const waiting = shown.steps.filter((step) => step.state === "Proposed");
  assert.deepEqual(
    waiting.map((step) => [step.kind, losesChanges(step), step.lastActivity !== null]),
    [
      ["RemoveWorktree", true, true],
      ["TrashOriginal", false, true],
    ],
  );
  assert.equal(shown.session, null);
  assert.ok(waiting.every((step) => step.consent && step.description !== ""));
});

// A worktree removal whose stored facts cannot say whether it had uncommitted
// changes is shown as losing them, as its consent takes it (traitsOf).
test("a worktree whose facts cannot be read shows as losing changes", async () => {
  const env = await makeWorld();
  env.world.add(`${WORKSPACE}/main`, 1, START);
  env.world.add(`${WORKSPACE}/main-wt`, 45, START, { main: `${WORKSPACE}/main`, branch: "feat" });
  const view = await env.run(applyNew(ALL, quiet));
  await env.dispose();
  const unreadable = {
    ...view,
    steps: view.steps.map((step) => ({ ...step, spec: { ...step.spec, facts: null } })),
  } as typeof view;
  const lose = (from: typeof view) =>
    runViewOf(decodeRunOutput(overTheWire(runJson(from))))
      .steps.filter((step) => step.kind === "RemoveWorktree")
      .map((step) => losesChanges(step));
  assert.deepEqual(lose(view), [false]);
  assert.deepEqual(lose(unreadable), [true]);
});

test("a scan as the CLI prints it counts into the preview", async () => {
  const env = await makeWorld();
  env.world.add(`${WORKSPACE}/old`, 120, START);
  env.world.add(`${WORKSPACE}/tutorials/react`, 120, START);
  const view = await env.run(scan(ALL));
  await env.dispose();
  const decoded = decodeScanOutput(overTheWire(scanJson(view)));
  assert.deepEqual(previewOf(decoded), {
    automatic: 3,
    archive: 1,
    trashOriginal: 1,
    trashRepo: 1,
    removeWorktree: 0,
    frees: 20_000,
  });
});

test("an app step carries its bundle id, and a run its config's changes, to the GUI", async () => {
  const env = await makeWorld();
  const old = bundle("com.example.Old", "Old");
  env.world.engine.drivers = [...env.world.engine.drivers, appFootprintDriver];
  env.world.engine.inventory = { bundles: [old], complete: true };
  env.world.engine.sizes.set(old.path, measured(5));
  const planned = await env.run(applyNew(ALL, quiet));
  await env.setConfig({ repos: { archive_days: configFile.repos.archive_days + 30 } });
  const view = await env.run(viewRun(planned.run.id));
  await env.dispose();
  const shown = runViewOf(decodeRunOutput(overTheWire(runJson(view))));
  const app = shown.steps.find((step) => step.kind === "Uninstall");
  assert.equal(app?.bundleId, "com.example.Old");
  // A driver's step says what it is, how risky, whose, and how it is chosen.
  assert.deepEqual(
    [app?.risk, app?.owner, app?.mode, app?.preselect, app?.alternativeOf],
    ["High", "Old", "Default", false, null],
  );
  assert.match(app?.action ?? "", /Uninstall/);
  // Whether it removes something for good, and the machine it acts on.
  // An app's uninstall takes its data, Lost even in the Trash: Destructive.
  assert.equal(app?.safety, "Destructive");
  assert.deepEqual(app?.machine, MACHINE);
  assert.ok(
    shown.steps.filter((step) => step.kind !== "Uninstall").every((step) => step.bundleId === null),
  );
  assert.notEqual(shown.configRevisionId, null);
  assert.notEqual(shown.latestConfigRevisionId, shown.configRevisionId);
  assert.deepEqual(shown.configDiff, [
    {
      _tag: "ThresholdChanged",
      field: "repos.archive_days",
      from: configFile.repos.archive_days,
      to: configFile.repos.archive_days + 30,
    },
  ]);
});

test("a run limited to a project carries its scope, and each step its category", async () => {
  const env = await makeWorld();
  const old = AbsolutePath.make(`${WORKSPACE}/old`);
  env.world.add(old, 120, START);
  const view = await env.run(applyNew({ _tag: "Project", path: old }, quiet));
  await env.dispose();
  const shown = runViewOf(decodeRunOutput(overTheWire(runJson(view))));
  assert.deepEqual(shown.scope, { _tag: "Project", path: old });
  assert.deepEqual(
    shown.steps.map((step) => [step.kind, step.category]),
    [
      ["GitGc", "Repos"],
      ["Archive", "Repos"],
      ["TrashOriginal", "Repos"],
    ],
  );
});

test("a run carries the scan roots of the config it was planned on, to group its steps", async () => {
  const env = await makeWorld();
  env.world.add(`${WORKSPACE}/clients/a/one`, 120, START);
  env.world.add(`${WORKSPACE}/clients/a/two`, 120, START);
  const view = await env.run(applyNew(ALL, quiet));
  // The config in force changes; the run keeps the roots it was planned with.
  await env.setConfig({ repos: { roots: ["~/Elsewhere"] } });
  const again = await env.run(viewRun(view.run.id));
  await env.dispose();
  const shown = runViewOf(decodeRunOutput(overTheWire(runJson(again))));
  assert.deepEqual(shown.scanRoots, [WORKSPACE, `${HOME}/Documents`]);
  const waiting = shown.steps.filter((step) => step.state === "Proposed");
  const [top] = groupSteps(waiting, shown.scanRoots);
  assert.equal(top?._tag === "Folder" ? top.label : null, "clients/a");
});

test("a cleanup's progress as the CLI prints it: driver, freed, why, blocker, totals", async () => {
  const env = await makeWorld();
  const tool = AbsolutePath.make(`${HOME}/Library/Caches/tool`);
  const other = AbsolutePath.make(`${HOME}/Library/Caches/other`);
  env.world.file = { ...env.world.file, sources: { caches: true } };
  const xcode = {
    _tag: "ProcessNotRunning",
    bundleIds: [],
    names: ["Xcode"],
    bundlePaths: [],
  } as const;
  env.world.engine.drivers = [
    fakeDriver("devToolData", [{ path: tool, key: "tool" }]),
    fakeDriver("xcode", [{ path: other, key: "derived" }], { guards: [xcode] }),
  ];
  env.world.engine.sizes.set(tool, measured(5_000));
  env.world.engine.sizes.set(other, measured(7_000));
  env.world.engine.host = { home: HOME, trashed: [], allocated: new Map([[`${tool}/a`, 4_096]]) };
  const measurement = await env.run(measure);
  env.world.engine.probes = {
    ...passingProbes,
    processes: Effect.succeed([
      {
        pid: 7,
        name: "Xcode",
        args: "/Applications/Xcode.app/Contents/MacOS/Xcode",
        launch: { _tag: "App", bundle: AbsolutePath.make("/Applications/Xcode.app") },
      },
    ]),
    bundleIdAt: () => Effect.succeed("com.apple.dt.Xcode"),
  };
  const select = [`devToolData/tool/ClearCache/${tool}`, `xcode/derived/ClearCache/${other}`];
  const ran = await env.run(
    applyFromMeasure({
      snapshot: MeasureSnapshotId.make(measurement.snapshot),
      select,
      confirmDestructive: [],
      discardChanges: false,
      hold: false,
    }),
  );
  const view = await env.run(viewRun(ran.run.id));
  await env.dispose();
  const shown = runViewOf(decodeRunOutput(overTheWire(runJson(view))));
  assert.deepEqual(
    shown.steps.map((step) => [
      step.driver,
      step.driverLabel,
      step.owner,
      step.state,
      step.freed,
      step.freedHow,
      step.detail,
      step.blocker?.id ?? null,
    ]),
    [
      ["devToolData", "Developer tools' data", "tool", "Done", 4_096, "Measured", null, null],
      [
        "xcode",
        "Xcode",
        "derived",
        "Held",
        null,
        null,
        "Xcode is running (pid 7)",
        "app:com.apple.dt.Xcode",
      ],
    ],
  );
  assert.equal(shown.steps[0]?.outcome?.freedBytes, 4_096);
  assert.deepEqual(
    shown.steps.map((step) => [step.phase, step.ask]),
    [
      ["Done", null],
      ["Waiting", "blocker:apps:com.apple.dt.Xcode"],
    ],
  );
  assert.deepEqual(shown.totals, { freed: 4_096, done: 1, skipped: 0, failed: 0, waiting: 1 });
  assert.deepEqual(
    (shown.groups ?? []).map((group) => [
      group.driver,
      group.driverLabel,
      group.state,
      group.freed,
    ]),
    [
      ["devToolData", "Developer tools' data", "Done", 4_096],
      ["xcode", "Xcode", "Blocked", 0],
    ],
  );
  assert.deepEqual(
    (shown.asks ?? []).map((ask) => [ask.id, ask.run, ask.kind, ask.title, ask.steps]),
    [["blocker:apps:com.apple.dt.Xcode", shown.ref, "Blocker", "Xcode is running", ["s2"]]],
  );
  assert.deepEqual([shown.acting, shown.paused, shown.resumable], [false, false, false]);
});

const ask = <A>(effect: Effect.Effect<A, CliFailed>) => Effect.runPromise(Effect.result(effect));

// The real CLI in its own process, as the plugin's server part runs it: what
// it prints decodes with the contract, and "nothing yet" is an exit code or
// null, never words to match.
describe("through the CLI's process", () => {
  const scratch = mkdtempSync(join(tmpdir(), "mac-cleanup-contract-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const config = join(scratch, "config.json");
  const options = Effect.runSync(
    cliOptions({ node: process.execPath, config, home: join(scratch, "home") }),
  );

  test("without a config: the NoConfig exit code, which status reads as none", async () => {
    const said = await ask(runCli(options, ["status"], StatusJson));
    assert.ok(Result.isFailure(said));
    assert.equal(said.failure.code, ExitCode.NoConfig);
    assert.equal(await Effect.runPromise(status(options)), null);
  });

  test("before the first run and measurement: null; the volume as the system tells it", async () => {
    writeFileSync(
      config,
      readFileSync(join(import.meta.dirname, "../config.example.json"), "utf8"),
    );
    assert.equal(await Effect.runPromise(latestOrNamed(options, null)), null);
    assert.equal(await Effect.runPromise(latestMeasure(options)), null);
    const volume = await Effect.runPromise(volumeNow(options));
    assert.ok(volume !== null && volume.totalBytes >= volume.freeBytes);
    assert.equal(volume.usedBytes, volume.totalBytes - volume.availableBytes);
  });

  test("a run that does not exist is the CLI's refusal, with its reason", async () => {
    const said = await ask(latestOrNamed(options, "r9"));
    assert.ok(Result.isFailure(said));
    assert.equal(said.failure.code, ExitCode.Failed);
    assert.notEqual(said.failure.message, "");
  });
});
