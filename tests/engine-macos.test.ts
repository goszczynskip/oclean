// The macOS layers over a scripted runner (no real tool runs): the guard
// probes say "could not tell" when lsof, Spotlight or ps time out or fail,
// so the guard stops the action; the process table is read from ps's two
// listings; booted simulators from simctl's JSON. The app inventory finds the
// bundles under its roots (nested ones too), reads each Info.plist through
// the runner, and is incomplete when a root that exists cannot be read; a
// container's metadata is Missing, Unreadable or Found.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { AbsolutePath, BundleId } from "../src/domain/primitives.ts";
import { AppInventory } from "../src/engine/drivers/appFootprint/inventory.ts";
import {
  evaluateAll,
  GuardProbes,
  type ProcessLine,
  processHits,
} from "../src/engine/guardEval.ts";
import { containerMetadataOf, readInventory } from "../src/engine/macos/appInventory.ts";
import {
  bootedFrom,
  macGuardProbes,
  openFrom,
  processTable,
  type Runner,
  withinHome,
} from "../src/engine/macos/guardProbes.ts";
import { resolveOwnership } from "../src/engine/ownership.ts";
import type { Outcome } from "../src/system/exec.ts";
import { HOME } from "./support/constants.ts";
import { exited } from "./support/outcomes.ts";
import { localPlaces, Places } from "../src/system/Places.ts";

// A folder that is there: lsof is asked only about what is.
const path = AbsolutePath.make(mkdtempSync(join(tmpdir(), "mac-cleanup-probes-")));
afterAll(() => rmSync(path, { recursive: true, force: true }));

// Answers by the argv's first word; anything else could not run.
const runner =
  (answers: Readonly<Record<string, Outcome>>): Runner =>
  ([command]) =>
    Effect.succeed(answers[command] ?? { _tag: "Failed", message: "not scripted" });

const timedOut: Outcome = { _tag: "TimedOut" };

const judge = (
  answers: Readonly<Record<string, Outcome>>,
  guards: Parameters<typeof evaluateAll>[0],
) =>
  Effect.runPromise(
    evaluateAll(guards, {
      map: resolveOwnership([], []),
      home: HOME,
      running: [],
      attended: false,
    }).pipe(
      Effect.provide(
        macGuardProbes(runner(answers)).pipe(
          Layer.provide(
            Layer.merge(AppInventory.fixed({ bundles: [], complete: true }), Places.local(HOME)),
          ),
        ),
      ),
    ),
  );

// A process table line, as processTable makes them.
const processLine = (
  pid: number,
  name: string,
  args: string,
  launch: ProcessLine["launch"],
): ProcessLine => ({ pid, name, args, launch });

describe("guard probes", () => {
  test("lsof timing out is could-not-tell, which stops the action", async () => {
    const verdict = await judge({ "/usr/sbin/lsof": timedOut }, [
      { _tag: "NoOpenHandles", paths: [path] },
    ]);
    assert.deepEqual(verdict, { _tag: "Stop", reasons: ["could not tell: lsof"] });
  });

  test("lsof finding nothing (exit 1, no output) passes; an open file fails", async () => {
    assert.deepEqual(
      await judge({ "/usr/sbin/lsof": exited("", 1) }, [{ _tag: "NoOpenHandles", paths: [path] }]),
      {
        _tag: "Go",
      },
    );
    const open = await judge({ "/usr/sbin/lsof": exited(`p12\nn${path}/db.sqlite\n`) }, [
      { _tag: "NoOpenHandles", paths: [path] },
    ]);
    assert.equal(open._tag, "Stop");
  });

  test("Spotlight timing out is could-not-tell for an absent owner", async () => {
    const guard = {
      _tag: "OwnerAbsent",
      bundleIds: [BundleId.make("com.vendor.gone")],
      teamIds: [],
      groups: [],
    } as const;
    const verdict = await judge({ "/usr/bin/mdfind": timedOut }, [guard]);
    assert.deepEqual(verdict, { _tag: "Stop", reasons: ["could not tell: apps"] });
    assert.deepEqual(await judge({ "/usr/bin/mdfind": exited("") }, [guard]), { _tag: "Go" });
  });

  test("an incomplete inventory cannot tell an owner is absent", async () => {
    const verdict = await Effect.runPromise(
      evaluateAll(
        [
          {
            _tag: "OwnerAbsent",
            bundleIds: [BundleId.make("com.vendor.gone")],
            teamIds: [],
            groups: [],
          },
        ],
        { map: resolveOwnership([], []), home: HOME, running: [], attended: false },
      ).pipe(
        Effect.provide(
          macGuardProbes(runner({ "/usr/bin/mdfind": exited("") })).pipe(
            Layer.provide(Places.local(HOME)),
            Layer.provide(AppInventory.fixed({ bundles: [], complete: false })),
          ),
        ),
      ),
    );
    assert.equal(verdict._tag, "Stop");
  });

  // An app's guard: its bundle id, its executable's name.
  const figma = {
    _tag: "ProcessNotRunning",
    bundleIds: [BundleId.make("com.figma.Desktop")],
    names: ["Figma"],
    bundlePaths: [],
  } as const;
  const ENTRY = "/opt/cleanup/src/main.ts";
  const me = { pid: 7, entries: [ENTRY] };

  test("ps failing is could-not-tell; its two listings make the table", async () => {
    const running = {
      _tag: "ProcessNotRunning",
      bundleIds: [],
      names: ["Xcode"],
      bundlePaths: [],
    } as const;
    assert.deepEqual(await judge({ "/bin/ps": timedOut }, [running]), {
      _tag: "Stop",
      reasons: ["could not tell: the process table could not be read"],
    });
    const table = processTable(
      "  1 0 /sbin/launchd\n 42 1 /Applications/Xcode.app/Contents/MacOS/Xcode\n",
      "  1 /sbin/launchd\n 42 /Applications/Xcode.app/Contents/MacOS/Xcode -NSDocumentRevisionsDebugMode\n",
      { pid: 7, entries: [ENTRY] },
    );
    assert.deepEqual(
      table?.map((line) => [line.pid, line.name]),
      [
        [1, "launchd"],
        [42, "Xcode"],
      ],
    );
    assert.equal(processTable(null, ""), null);
  });

  test("a confined cleanup is held up only by its home's processes and its host, never by another that names the same app", () => {
    const home = "/tmp/fixture/home";
    const started = { _tag: "Started", by: "opencode-pty" } as const;
    const table = [
      processLine(1, "Paintbox", `${home}/Applications/Paintbox.app/Contents/MacOS/Paintbox`, {
        _tag: "App",
        bundle: AbsolutePath.make(`${home}/Applications/Paintbox.app`),
      }),
      processLine(
        2,
        "sh",
        `/bin/sh -c sleep 600; : ${home}/Applications/Paintbox.app/Contents/MacOS/Paintbox`,
        started,
      ),
      processLine(3, "zsh", "/bin/zsh -c grep -rn dev.fixture.paintbox e2e", started),
      processLine(4, "Paintbox", "/Applications/Paintbox.app/Contents/MacOS/Paintbox", {
        _tag: "App",
        bundle: AbsolutePath.make("/Applications/Paintbox.app"),
      }),
      processLine(5, "OpenCode", "/Applications/OpenCode.app/Contents/MacOS/OpenCode", {
        _tag: "Host",
        name: "OpenCode",
      }),
      processLine(6, "x", `${home}x/Applications/Paintbox.app/Contents/MacOS/Paintbox`, started),
    ];
    assert.deepEqual(
      withinHome(table, home)?.map((one) => one.pid),
      [1, 2, 5],
    );
    assert.deepEqual(
      withinHome(table, null)?.map((one) => one.pid),
      [1, 2, 3, 4, 5, 6],
      "unconfined: the whole Mac",
    );
    assert.equal(withinHome(null, home), null, "could not tell stays could not tell");
    const paintbox = {
      _tag: "ProcessNotRunning",
      bundleIds: [BundleId.make("dev.fixture.paintbox")],
      names: ["Paintbox"],
      bundlePaths: [AbsolutePath.make(`${home}/Applications/Paintbox.app`)],
    } as const;
    assert.deepEqual(
      processHits(paintbox, withinHome(table, home) ?? []).map((one) => one.pid),
      [1, 2],
    );
    assert.deepEqual(
      processHits(paintbox, table).map((one) => one.pid),
      [1, 2, 3, 4],
      "the real guard, unconfined, still sees every Paintbox",
    );
  });

  test("the process table leaves out the cleanup's own process, whose arguments name the apps", () => {
    const own = `  7 /usr/local/bin/node ${ENTRY} preflight --selection [{"owner":"appFootprint/com.figma.Desktop"}]\n`;
    assert.deepEqual(processTable(`  7 1 node\n`, own, me), []);
    const stranger = { pid: 8, entries: ["/elsewhere/main.ts"] };
    assert.equal(processHits(figma, processTable(`  7 1 node\n`, own, stranger) ?? [])[0]?.pid, 7);
  });

  test("and every other cleanup and what they started; an app beside them still counts", () => {
    const comm = [
      "  7 1 node",
      "  9 7 /usr/sbin/lsof",
      " 20 1 node",
      " 21 20 /usr/bin/du",
      " 30 1 /Applications/Figma.app/Contents/MacOS/Figma",
    ].join("\n");
    const args = [
      `  7 node ${ENTRY} apply --continue r3`,
      "  9 /usr/sbin/lsof -Fpcn +D /Users/me/Library/Caches/com.figma.Desktop",
      ` 20 node ${ENTRY} app-icon /Users/me/Library/Caches/com.figma.Desktop --json`,
      " 21 /usr/bin/du -k -x -s /Users/me/Library/Caches/com.figma.Desktop",
      " 30 /Applications/Figma.app/Contents/MacOS/Figma",
    ].join("\n");
    const table = processTable(comm, args, me) ?? [];
    assert.deepEqual(
      table.map((line) => line.pid),
      [30],
    );
    assert.deepEqual(
      processHits(figma, table).map((line) => line.name),
      ["Figma"],
    );
  });

  test("simctl's JSON counts the booted devices; anything else cannot tell", () => {
    assert.equal(
      bootedFrom(
        JSON.stringify({ devices: { "iOS 18": [{ state: "Booted" }, { state: "Shutdown" }] } }),
      ),
      1,
    );
    assert.equal(bootedFrom("not json"), null);
    assert.equal(bootedFrom(null), null);
    assert.equal(openFrom({ _tag: "Failed", message: "x" }), null);
  });

  test("probes are not asked when nothing needs them; GuardProbes is the macOS layer", async () => {
    const probes = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* GuardProbes;
      }).pipe(
        Effect.provide(
          macGuardProbes(runner({})).pipe(
            Layer.provide(
              Layer.merge(AppInventory.fixed({ bundles: [], complete: true }), Places.local(HOME)),
            ),
          ),
        ),
      ),
    );
    assert.equal(await Effect.runPromise(probes.unsynced([path])), null);
  });
});

// plutil -extract: only the identifier is there.
const extract: Runner = (argv) =>
  Effect.succeed(
    argv[2] === "MCMMetadataIdentifier"
      ? exited("com.example.tool\n")
      : { _tag: "Failed", message: "no key" },
  );

describe("the app inventory", () => {
  const roots = mkdtempSync(join(tmpdir(), "mac-cleanup-apps-"));
  const apps = join(roots, "Applications");
  const locked = join(roots, "Locked");
  const app = join(apps, "Tool.app");
  mkdirSync(join(app, "Contents/PlugIns/Share.appex"), { recursive: true });
  mkdirSync(join(apps, "Utilities/Other.app/Contents"), { recursive: true });
  mkdirSync(locked);
  chmodSync(locked, 0o000);
  afterAll(() => {
    chmodSync(locked, 0o755);
    rmSync(roots, { recursive: true, force: true });
  });

  // plutil answers by the Info.plist it is given.
  const infos: Record<string, string> = {
    [join(app, "Contents/Info.plist")]: JSON.stringify({
      CFBundleIdentifier: "com.example.tool",
      CFBundleName: "Tool",
    }),
    [join(app, "Contents/PlugIns/Share.appex/Contents/Info.plist")]: JSON.stringify({
      CFBundleIdentifier: "com.example.tool.share",
    }),
    [join(apps, "Utilities/Other.app/Contents/Info.plist")]: JSON.stringify({
      CFBundleIdentifier: "com.example.other",
    }),
  };
  const plutil: Runner = (argv) => {
    const file = argv.at(-1) ?? "";
    const said = infos[file];
    return Effect.succeed(
      said === undefined ? { _tag: "Failed", message: "no plist" } : exited(said),
    );
  };

  test("finds apps and their nested bundles under readable roots, complete", async () => {
    const found = await Effect.runPromise(
      readInventory(
        plutil,
        [
          { path: apps, depth: 3 },
          { path: join(roots, "missing"), depth: 2 },
        ],
        localPlaces(HOME),
      ),
    );
    assert.equal(found.complete, true);
    assert.deepEqual(
      found.bundles
        .map((one) => [one.bundleId, one.kind, one.parent])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ["com.example.other", "app", null],
        ["com.example.tool", "app", null],
        ["com.example.tool.share", "extension", "com.example.tool"],
      ],
    );
  });

  test("a root that exists but cannot be read makes it incomplete", async () => {
    const found = await Effect.runPromise(
      readInventory(
        plutil,
        [
          { path: apps, depth: 3 },
          { path: locked, depth: 2 },
        ],
        localPlaces(HOME),
      ),
    );
    assert.equal(found.complete, false);
  });

  test("a container's metadata: Missing without its plist, Unreadable when refused, else Found", async () => {
    const container = AbsolutePath.make(join(roots, "Container"));
    mkdirSync(container);
    assert.deepEqual(await Effect.runPromise(containerMetadataOf(plutil, container)), {
      _tag: "Missing",
    });
    writeFileSync(join(container, ".com.apple.containermanagerd.metadata.plist"), "x");
    assert.deepEqual(await Effect.runPromise(containerMetadataOf(extract, container)), {
      _tag: "Found",
      metadata: { identifier: "com.example.tool", applicationBundle: null, teamId: null },
    });
    chmodSync(join(container, ".com.apple.containermanagerd.metadata.plist"), 0o000);
    chmodSync(container, 0o000);
    assert.deepEqual(await Effect.runPromise(containerMetadataOf(extract, container)), {
      _tag: "Unreadable",
    });
    chmodSync(container, 0o755);
  });
});
