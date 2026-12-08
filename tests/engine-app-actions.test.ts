// Verifying and running the app-footprint driver's actions, with TrashApp's
// behaviour ported: an app is known by its bundle id (another app at the same
// path, or none, is never trashed in its place), an app open or opened since
// it was planned stays, an app the owner keeps now stays, Finder's password
// is never asked unattended; a shared group container stays when another app
// lists it by now; a leftover needs a complete inventory. Running: agents are
// booted out first, Finder trashes what needs a password, a cask's brew
// --zap runs first, a reset deletes the preferences domain, and paths gone
// since are skipped.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { AbsolutePath, type BundleId } from "../src/domain/primitives.ts";
import type { ActionProposal } from "../src/engine/action.ts";
import { appFootprintDriver } from "../src/engine/drivers/appFootprint/driver.ts";
import {
  type AppDetails,
  AppInventory,
  defaultPolicy,
  type InstalledBundle,
} from "../src/engine/drivers/appFootprint/inventory.ts";
import type { Verdict } from "../src/engine/guard.ts";
import { type GuardContext, type GuardProbesApi } from "../src/engine/guardEval.ts";
import { Host } from "../src/engine/host.ts";
import { AppGroupId } from "../src/engine/ids.ts";
import { Walker } from "../src/engine/walker.ts";
import {
  bundle,
  caskApp,
  DAY,
  defaultDetails,
  everyApp,
  folders,
  proposalsOf,
  storeApp,
  surveyed,
  used,
  type Surveyed,
  world,
  writer,
} from "./support/appFootprint.ts";
import { noEvictor, noReposEnv, probes } from "./support/engine.ts";
import { HOME, lib, NOW } from "./support/constants.ts";
import { guardCoverage, onLayer } from "./support/guardStops.ts";
import { Places } from "../src/system/Places.ts";

const applications = { "/Applications": ["Writer.app", "Reader.app", "Editor.app"] };
const base = surveyed({ extraFolders: applications });

const only = async (key: string, kind: string, found: Promise<Surveyed> = base) => {
  const [one] = proposalsOf(await found, key, kind);
  return one ?? assert.fail(`no ${kind} for ${key}`);
};

interface Now {
  readonly bundles?: ReadonlyArray<InstalledBundle>;
  readonly complete?: boolean;
  readonly details?: ReadonlyMap<BundleId, AppDetails>;
  readonly keep?: ReadonlyArray<BundleId>;
  readonly probes?: Partial<GuardProbesApi>;
  readonly attended?: boolean;
}

const verify = async (action: ActionProposal, now: Now = {}): Promise<Verdict> => {
  const { map } = await base;
  const context: GuardContext = { map, home: HOME, running: [], attended: now.attended ?? true };
  const inventory = AppInventory.fixed(
    { bundles: now.bundles ?? everyApp, complete: now.complete ?? true },
    new Map(),
    {
      details: now.details ?? defaultDetails,
      policy: { ...defaultPolicy, keep: now.keep ?? [] },
    },
  );
  return Effect.runPromise(
    appFootprintDriver
      .verify(action, context)
      .pipe(
        Effect.provide(
          Layer.mergeAll(
            inventory,
            probes(now.probes),
            Host.fixed({ home: HOME, folders }),
            Walker.fixed(new Map()),
            noReposEnv,
            noEvictor,
            noEvictor,
          ),
        ),
      ),
  );
};

const reasons = (verdict: Verdict) => (verdict._tag === "Stop" ? verdict.reasons : []);

describe("verifying an uninstall", () => {
  test("an unused app nobody keeps, closed and unchanged, goes", async () => {
    assert.deepEqual(await verify(await only(writer.bundleId, "Uninstall")), { _tag: "Go" });
  });

  test("an app open now stays", async () => {
    const helper = `${writer.path}/Contents/Frameworks/Writer Helper.app/Contents/MacOS/Writer Helper`;
    const line = {
      pid: 7,
      name: "Writer Helper",
      args: helper,
      launch: { _tag: "App", bundle: writer.path } as const,
    };
    const verdict = await verify(await only(writer.bundleId, "Uninstall"), {
      probes: { processes: Effect.succeed([line]) },
    });
    assert.ok(reasons(verdict).some((reason) => reason.includes("is running")));
  });

  test("an unreadable process table stops it: could not tell", async () => {
    const verdict = await verify(await only(writer.bundleId, "Uninstall"), {
      probes: { processes: Effect.succeed(null) },
    });
    assert.ok(reasons(verdict).some((reason) => reason.startsWith("could not tell")));
  });

  test("an app opened since it was planned stays", async () => {
    const details = new Map([...defaultDetails, [writer.bundleId, used(NOW)]]);
    const verdict = await verify(await only(writer.bundleId, "Uninstall"), { details });
    assert.deepEqual(reasons(verdict), ["it was opened since it was planned"]);
  });

  test("another app at the same path is not trashed in its place; a gone app neither", async () => {
    const action = await only(writer.bundleId, "Uninstall");
    const other = bundle("org.other.App", "Writer");
    const others = everyApp.filter((one) => one !== writer);
    assert.deepEqual(reasons(await verify(action, { bundles: [...others, other] })), [
      "another app is at this path",
    ]);
    assert.deepEqual(reasons(await verify(action, { bundles: others })), ["it is gone"]);
  });

  test("an app the owner keeps now stays", async () => {
    const verdict = await verify(await only(writer.bundleId, "Uninstall"), {
      keep: [writer.bundleId],
    });
    assert.deepEqual(reasons(verdict), ["the owner keeps it"]);
  });

  test("a group container another app lists by now stays", async () => {
    const newcomer = bundle("com.acme.reader", "Acme Reader", {
      appGroups: [AppGroupId.make("group.com.acme.writer")],
    });
    const verdict = await verify(await only(writer.bundleId, "Uninstall"), {
      bundles: [...everyApp, newcomer],
    });
    assert.deepEqual(reasons(verdict), ["group.com.acme.writer is shared with Acme Reader now"]);
  });

  test("Finder's password is never asked unattended", async () => {
    const action = await only(storeApp.bundleId, "Uninstall");
    assert.deepEqual(await verify(action), { _tag: "Go" });
    const verdict = await verify(action, { attended: false });
    assert.ok(reasons(verdict).some((reason) => reason.startsWith("needs an administrator")));
  });

  test("facts that do not decode are an error, not a verdict", async () => {
    const action = await only(writer.bundleId, "Uninstall");
    const broken = { ...action, facts: { bundleId: "not an id" } };
    await assert.rejects(verify(broken));
  });
});

describe("verifying a leftover removal", () => {
  test("an app list incomplete by now stops it", async () => {
    const action = await only("leftover:com.gone.catalyst", "RemoveLeftovers");
    assert.deepEqual(await verify(action), { _tag: "Go" });
    assert.deepEqual(reasons(await verify(action, { complete: false })), [
      "the app list is incomplete now",
    ]);
  });

  test("an owner Spotlight finds by now stops it", async () => {
    const action = await only("leftover:com.gone.catalyst", "RemoveLeftovers");
    const verdict = await verify(action, {
      probes: { installed: () => Effect.succeed(["com.gone.catalyst"]) },
    });
    assert.ok(reasons(verdict).some((reason) => reason.includes("installed")));
  });
});

// `gone`: names no longer in the Caches folder since the plan.
const recordingHost = (
  answers: Record<string, string>,
  ran: Array<string>,
  gone: ReadonlyArray<string> = [],
) => {
  const trashed: Array<AbsolutePath> = [];
  const caches = (folders[lib("Caches")] ?? []).filter((name) => !gone.includes(name));
  const fixed = Effect.runSync(
    Effect.gen(function* () {
      const machine = yield* Host;
      return machine;
    }).pipe(
      Effect.provide(
        Host.fixed({
          home: HOME,
          answers,
          folders: { ...folders, ...applications, [lib("Caches")]: caches },
          trashed,
          // The Trash finds them gone.
          gone: gone.map((name) => lib(`Caches/${name}`)),
        }),
      ),
    ),
  );
  const layer = Layer.succeed(Host, {
    ...fixed,
    run: (argv, cwd) => {
      ran.push(argv.join(" "));
      return fixed.run(argv, cwd);
    },
  });
  return { layer, trashed };
};

const execute = (
  action: ActionProposal,
  answers: Record<string, string> = {},
  gone: ReadonlyArray<string> = [],
) => {
  const ran: Array<string> = [];
  const host = recordingHost({ "id -u": "501\n", ...answers }, ran, gone);
  const machine = Layer.mergeAll(
    host.layer,
    Places.local(HOME),
    Walker.fixed(new Map()),
    AppInventory.fixed({ bundles: everyApp, complete: true }),
    noReposEnv,
    noEvictor,
  );
  return Effect.runPromise(appFootprintDriver.execute(action).pipe(Effect.provide(machine))).then(
    () => ({ ran, trashed: host.trashed }),
  );
};

describe("running", () => {
  test("an uninstall boots out the app's agents, then trashes what is still there", async () => {
    const action = await only(writer.bundleId, "Uninstall");
    const { ran, trashed } = await execute(action, {}, ["com.acme.writer.ShipIt"]);
    assert.deepEqual(ran, ["id -u", "launchctl bootout gui/501/com.acme.writer.agent"]);
    assert.ok(trashed.includes(writer.path));
    assert.ok(trashed.includes(lib("Caches/com.acme.writer")));
    // Planned, gone since: skipped, not failed.
    assert.ok(action.targets.includes(lib("Caches/com.acme.writer.ShipIt")));
    assert.ok(!trashed.includes(lib("Caches/com.acme.writer.ShipIt")));
  });

  test("an App Store app goes through Finder, with its path as an argument", async () => {
    const action = await only(storeApp.bundleId, "Uninstall");
    const script = 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)';
    const finder = `osascript -e on run argv -e ${script} -e end run ${storeApp.path}`;
    const { ran } = await execute(action, { [finder]: "" });
    assert.ok(ran.includes(finder));
  });

  test("a cask is uninstalled by brew --zap first", async () => {
    const action = await only(caskApp.bundleId, "Uninstall");
    const brew = "brew uninstall --cask --zap cask-editor";
    const { ran } = await execute(action, { [brew]: "" });
    assert.ok(ran.includes(brew));
    await assert.rejects(execute(action), "brew failing fails the step");
  });

  test("a reset deletes the preferences domain first, and keeps the app", async () => {
    const action = await only(writer.bundleId, "ResetApp");
    const { ran, trashed } = await execute(action);
    assert.deepEqual(ran, ["defaults delete com.acme.writer"]);
    assert.ok(!trashed.includes(writer.path));
    assert.ok(trashed.includes(lib("Preferences/com.acme.writer.plist")));
  });

  test("a notice has nothing to run", async () => {
    const [notice] = proposalsOf(await base, "unreadable");
    await assert.rejects(execute(notice ?? assert.fail("no notice")));
  });
});

describe("unused for apps.unused_days", () => {
  test("apps.unused_days decides what is unused: due; an app in use is only offered", async () => {
    const recent = new Map([...defaultDetails, [writer.bundleId, used(NOW - 10 * DAY)]]);
    const short = await surveyed({
      details: recent,
      policy: { keep: [], held: [], unusedFor: 7 * DAY },
    });
    assert.deepEqual(
      proposalsOf(short, writer.bundleId, "Uninstall").map((one) => one.due !== false),
      [true],
    );
    const long = await surveyed({
      details: recent,
      policy: { keep: [], held: [], unusedFor: 30 * DAY },
    });
    const [offered] = proposalsOf(long, writer.bundleId, "Uninstall");
    assert.equal(offered?.due, false);
    assert.ok(offered?.why.includes("last opened 10 days ago"));
  });
});

describe("law GD1: every guard the app-footprint driver plans stops its step", () => {
  const coverage = guardCoverage(appFootprintDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    const { proposals, map } = await base;
    const run = onLayer(world({ extraFolders: applications }));
    await coverage.check(proposals, { run, map, home: HOME });
  });
});
