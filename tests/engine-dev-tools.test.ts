// The developer tools' data driver: OpenCode's vacuum only when the free list
// is worth it (and never while it runs), snapshots of projects it no longer
// knows, its old storage only reported; AI agents keep the version in use and
// the one before; Pulumi keeps the newest plugin of each kind; VS Code's
// orphaned workspace state and obsolete extensions wait for VS Code to close;
// JetBrains keeps the newest cache of each IDE; Codex's leftover downloads go
// only when a day old.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { AbsolutePath } from "../src/domain/primitives.ts";
import type { PathStat } from "../src/engine/host.ts";
import { knownBytes } from "../src/engine/action.ts";
import { agentOldVersions } from "../src/engine/drivers/devToolData/agents.ts";
import { devToolDataDriver } from "../src/engine/drivers/devToolData/driver.ts";
import { obsoleteNames, workspaceTarget } from "../src/engine/drivers/devToolData/editors.ts";
import { freePages } from "../src/engine/drivers/devToolData/opencode.ts";
import { pluginOf } from "../src/engine/drivers/devToolData/pulumi.ts";
import { at, HOME, NOW } from "./support/constants.ts";
import { probes } from "./support/engine.ts";
import {
  checkGuards,
  type Machine,
  argvOf,
  findIdle,
  machine,
  proposalsOf,
  surveyOf,
  trashed,
} from "./support/engineWorld.ts";
import { guardCoverage } from "./support/guardStops.ts";

const drivers = [devToolDataDriver];
const opencode = at(".local/share/opencode");
const db = `${opencode}/opencode.db`;
const projects = JSON.stringify([
  { id: "aaa", worktree: at("Workspace/kept") },
  { id: "bbb", worktree: at("Workspace/gone") },
]);

const world = (freeList: string) => ({
  drivers,
  host: {
    answers: {
      [`sqlite3 -readonly -json ${db} select id, worktree from project`]: projects,
      [`sqlite3 -readonly ${db} PRAGMA page_size; PRAGMA freelist_count;`]: freeList,
      [findIdle(`${opencode}/log`, 7 * 1440)]: `${opencode}/log/old.log\n`,
    },
    folders: {
      [opencode]: ["opencode.db", "snapshot", "storage", "bin", "log", "worktree", "auth.json"],
      [`${opencode}/snapshot`]: ["aaa", "bbb", "ccc"],
      [`${opencode}/log`]: ["old.log", "new.log"],
      [`${opencode}/bin`]: ["gopls"],
      [at("Workspace/kept")]: [],
    },
  },
});

describe("OpenCode", () => {
  const surveyed = surveyOf(world("4096\n640988\n"));

  test("VACUUM gives back the free list, only while OpenCode is closed", async () => {
    const [vacuum] = proposalsOf(await surveyed, "VacuumDatabase");
    assert.deepEqual(argvOf(vacuum), ["sqlite3", db, "VACUUM"]);
    assert.equal(vacuum && knownBytes(vacuum.frees), 4096 * 640_988);
    assert.equal(vacuum?.risk, "Medium");
    const running = vacuum?.guards.find((guard) => guard._tag === "ProcessNotRunning");
    assert.ok(running?._tag === "ProcessNotRunning" && running.names.includes("opencode"));
  });

  test("a small free list is not worth rewriting the database", async () => {
    const small = await surveyOf(world("4096\n10\n"));
    assert.equal(proposalsOf(small, "VacuumDatabase").length, 0);
    assert.equal(freePages("4096\n10\n"), 40_960);
    assert.equal(freePages("Error: no such table"), null);
  });

  test("snapshots of projects gone from disk or unknown go; a live project's stay", async () => {
    const parts = new Set<string>(
      proposalsOf(await surveyed, "TrashToolData").flatMap((one) => one.targets),
    );
    assert.ok(parts.has(`${opencode}/snapshot/bbb`));
    assert.ok(parts.has(`${opencode}/snapshot/ccc`));
    assert.ok(!parts.has(`${opencode}/snapshot/aaa`));
  });

  test("only logs a week old go; downloaded binaries go whole", async () => {
    const parts = proposalsOf(await surveyed, "TrashToolData");
    const logs = parts.find((one) => one.targets[0]?.includes("/log/"));
    assert.deepEqual(trashed(logs), [`${opencode}/log/old.log`]);
    assert.ok(parts.some((one) => one.targets[0] === `${opencode}/bin/gopls`));
  });

  test("the old JSON store is only reported; worktrees and credentials are not claimed", async () => {
    const { map, proposals } = await surveyed;
    const storage = proposals.find((one) => one.targets[0] === `${opencode}/storage`);
    assert.equal(storage?.effect._tag, "ReportOnly");
    assert.equal(map.claims.get(AbsolutePath.make(`${opencode}/worktree`)), undefined);
    assert.equal(map.claims.get(AbsolutePath.make(`${opencode}/auth.json`)), undefined);
  });
});

const versions = at(".local/share/claude/versions");
const agentHost = (link: string) => ({
  links: { [at(".local/bin/claude")]: `${versions}/${link}` },
  folders: { [versions]: ["2.1.289", "2.1.331", "2.1.334"] },
});

describe("AI agents' versions", () => {
  const paths = ["2.1.289", "2.1.331", "2.1.334", "2.1.9"].map((one) =>
    AbsolutePath.make(`${versions}/${one}`),
  );

  test("the active version and the one before it stay; older ones go", () => {
    const active = AbsolutePath.make(`${versions}/2.1.334`);
    assert.deepEqual(agentOldVersions(paths, active), [`${versions}/2.1.289`, `${versions}/2.1.9`]);
  });

  test("a version newer than the active one (an update waiting) stays", () => {
    const active = AbsolutePath.make(`${versions}/2.1.331`);
    assert.deepEqual(agentOldVersions(paths, active), [`${versions}/2.1.9`]);
  });

  test("when the link cannot be read, every version stays", () => {
    assert.deepEqual(agentOldVersions(paths, null), []);
  });

  test("verify stops when the CLI was switched to the version planned to go", async () => {
    const surveyed = await surveyOf({ drivers, host: agentHost("2.1.334") });
    const [old] = proposalsOf(surveyed, "TrashOldVersion");
    assert.deepEqual(old?.targets, [`${versions}/2.1.289`]);
    assert.ok(old);
    const verdict = await Effect.runPromise(
      devToolDataDriver
        .verify(old, { map: surveyed.map, home: HOME, running: [], attended: true })
        .pipe(
          Effect.provide(Layer.merge(machine({ drivers, host: agentHost("2.1.289") }), probes())),
        ),
    );
    assert.deepEqual(verdict, { _tag: "Stop", reasons: ["this version is in use now"] });
  });
});

const plugins = at(".pulumi/plugins");
const listed = [
  "resource-auth0-v2.15.0",
  "resource-auth0-v2.15.0.lock",
  "resource-auth0-v2.9.0",
  "resource-auth0-v2.9.0.lastused",
  "resource-azure-native-v2.18.0",
  "resource-azure-native-v2.18.0.lastused",
];
const folders = { [plugins]: listed };
// Only these are folders; the rest are pulumi's files beside them.
const folder = (name: string): readonly [string, PathStat] => [
  `${plugins}/${name}`,
  { kind: "directory", bytes: 0, modified: NOW, accessed: NOW, device: 1, inode: 1 },
];
const stats = Object.fromEntries(
  ["resource-auth0-v2.15.0", "resource-auth0-v2.9.0", "resource-azure-native-v2.18.0"].map((name) =>
    folder(name),
  ),
);

describe("Pulumi plugins", () => {
  test("all but the newest of each plugin go, with pulumi's own command", async () => {
    const surveyed = await surveyOf({
      drivers,
      host: { answers: { "pulumi version": "v3" }, folders, stats },
    });
    const removed = proposalsOf(surveyed, "RemovePlugin");
    assert.deepEqual(
      removed.map((one) => argvOf(one)),
      [["pulumi", "plugin", "rm", "resource", "auth0", "2.9.0", "--yes"]],
    );
  });

  test("a plugin's last-use file is its plugin's, never a plugin of its own, and watched as its last use", async () => {
    // A file named like a plugin folder is not one (pulumi refused
    // "6.23.1.lastused" as a version).
    const surveyed = await surveyOf({
      drivers,
      host: {
        answers: { "pulumi version": "v3" },
        folders: { [plugins]: [...listed, "resource-x-v6.23.1.lastused"] },
        stats,
      },
    });
    const removed = proposalsOf(surveyed, "RemovePlugin");
    assert.equal(removed.length, 1);
    const [only] = removed;
    const since = only?.guards.find((guard) => guard._tag === "NotModifiedSince");
    assert.deepEqual(since?._tag === "NotModifiedSince" ? since.paths : [], [
      `${plugins}/resource-auth0-v2.9.0`,
      `${plugins}/resource-auth0-v2.9.0.lastused`,
    ]);
    // Claimed with its plugin, as old as it is: nobody else's.
    const claimed = surveyed.map.claims.get(
      AbsolutePath.make(`${plugins}/resource-auth0-v2.9.0.lastused`),
    );
    assert.equal(claimed?.facet, "old");
  });

  test("without pulumi the old plugin, its lock and its last-use files go to the Trash", async () => {
    const withLock = { ...folders, [plugins]: [...listed, "resource-auth0-v2.9.0.lock"] };
    const surveyed = await surveyOf({ drivers, host: { folders: withLock, stats } });
    const [removed] = proposalsOf(surveyed, "RemovePlugin");
    assert.deepEqual(trashed(removed), [
      `${plugins}/resource-auth0-v2.9.0`,
      `${plugins}/resource-auth0-v2.9.0.lastused`,
      `${plugins}/resource-auth0-v2.9.0.lock`,
    ]);
  });

  test("a plugin folder's name says its kind, name and version", () => {
    assert.deepEqual(pluginOf("resource-azure-native-v2.18.0"), {
      kind: "resource",
      name: "azure-native",
      version: "2.18.0",
    });
    assert.equal(pluginOf("resource-auth0-v2.15.0.lock"), null);
    assert.equal(pluginOf("resource-cloudflare-v6.23.1.lastused"), null);
  });
});

const storage = at("Library/Application Support/Code/User/workspaceStorage");
const extensions = at(".vscode/extensions");
const EDITORS_WORLD: Machine = {
  drivers,
  host: {
    texts: {
      [`${storage}/h1/workspace.json`]: JSON.stringify({
        folder: `file://${at("gone%20folder")}`,
      }),
      [`${storage}/h2/workspace.json`]: JSON.stringify({ folder: `file://${at("here")}` }),
      [`${storage}/h3/workspace.json`]: JSON.stringify({ folder: "vscode-remote://ssh/x" }),
      [`${extensions}/.obsolete`]: JSON.stringify({
        "ms-python.python-2025.0.0": true,
        "../x": true,
        "a.b-1": false,
      }),
    },
    folders: {
      [storage]: ["h1", "h2", "h3"],
      [`${storage}/h1`]: ["workspace.json"],
      [`${storage}/h2`]: ["workspace.json"],
      [`${storage}/h3`]: ["workspace.json"],
      [at("here")]: [],
      [extensions]: ["ms-python.python-2025.0.0", "ms-python.python-2025.2.0"],
      [at("Library/Application Support/Code/logs")]: ["20261201"],
    },
  },
};

describe("editors", () => {
  const surveyed = surveyOf(EDITORS_WORLD);

  test("state of a folder that is gone goes; a remote one is never judged", async () => {
    const orphans = (await surveyed).proposals.find(
      (one) => one.kind === "TrashEditorData" && one.why.includes("no longer exists"),
    );
    assert.deepEqual(trashed(orphans), [`${storage}/h1`]);
  });

  test("an extension .obsolete marks goes; odd names and false values do not", async () => {
    assert.deepEqual(obsoleteNames(JSON.stringify({ "a.b-1": true, "../x": true, c: false })), [
      "a.b-1",
    ]);
    const obsolete = (await surveyed).proposals.find(
      (one) => one.kind === "TrashEditorData" && one.why.includes("replaced"),
    );
    assert.deepEqual(trashed(obsolete), [`${extensions}/ms-python.python-2025.0.0`]);
  });

  test("every VS Code action, the logs rule's too, waits for VS Code to close", async () => {
    const vscode = (await surveyed).proposals.filter((one) => one.owner.key === "vscode");
    assert.ok(vscode.some((one) => one.kind === "TrashContents"));
    for (const one of vscode) {
      const running = one.guards.find((guard) => guard._tag === "ProcessNotRunning");
      assert.ok(
        running?._tag === "ProcessNotRunning" &&
          running.bundleIds.some((id) => id === "com.microsoft.VSCode"),
      );
    }
  });

  test("a workspace file URL is decoded to its path", () => {
    assert.equal(
      workspaceTarget(JSON.stringify({ folder: "file:///Users/a/b%20c" })),
      "/Users/a/b c",
    );
  });
});

const caches = at("Library/Caches/JetBrains");
const runtimes = at(".cache/codex-runtimes");
const JETBRAINS_WORLD: Machine = {
  drivers,
  host: {
    answers: { [findIdle(runtimes, 1440)]: `${runtimes}/codex-runtime-install-old\n` },
    folders: {
      [caches]: ["IntelliJIdea2024.3", "IntelliJIdea2025.2", "WebStorm2025.1", "log"],
      [runtimes]: [
        "codex-primary-runtime",
        "codex-runtime-install-old",
        "codex-runtime-install-new",
      ],
    },
  },
};

describe("JetBrains and Codex", () => {
  const surveyed = surveyOf(JETBRAINS_WORLD);

  test("all but the newest cache of each IDE go", async () => {
    const old = proposalsOf(await surveyed, "TrashToolCache", "jetbrains").flatMap(
      (one) => one.targets,
    );
    assert.deepEqual(old, [`${caches}/IntelliJIdea2024.3`]);
  });

  test("Codex's runtime downloads go only when a day old; the active runtime stays", async () => {
    const [staging] = proposalsOf(await surveyed, "TrashItems", "codex");
    assert.deepEqual(trashed(staging), [`${runtimes}/codex-runtime-install-old`]);
  });
});

describe("law GD1: every guard the driver plans stops its step", () => {
  const coverage = guardCoverage(devToolDataDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    await checkGuards(coverage, world("4096\n640988\n"));
    await checkGuards(coverage, { drivers, host: agentHost("2.1.334") });
    await checkGuards(coverage, {
      drivers,
      host: { answers: { "pulumi version": "v3" }, folders, stats },
    });
    await checkGuards(coverage, EDITORS_WORLD);
    await checkGuards(coverage, JETBRAINS_WORLD);
  });
});
