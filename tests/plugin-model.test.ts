// The settings editor's model: one table of folders over config.json's four
// lists. A rule change moves an entry between the lists and touches nothing
// else; a glob never becomes a scan root.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { assert as check, constantFrom, property } from "fast-check";
import {
  appKeepOf,
  DEFAULT_CONFIG,
  firstConfig,
  folderRows,
  foundAt,
  foundFolders,
  isConfigKeptApp,
  keptElsewhere,
  type FolderRow,
  type Rule,
  shownApps,
  suggestions,
  withConfigKeptApp,
  withRow,
  withRule,
  withoutRow,
} from "../plugin/src/gui/model.ts";
import type { AppView, Config } from "../plugin/src/rpc.ts";
import { ago, human } from "../plugin/src/gui/words.ts";
import { HOME } from "./support/constants.ts";

const config: Config = {
  ...DEFAULT_CONFIG,
  repos: {
    ...DEFAULT_CONFIG.repos,
    roots: ["~/Workspace", "~/.local/share/opencode/worktree"],
    archive_roots: ["~/Workspace"],
    delete: { paths: ["~/Workspace/tutorials/**"], names: ["test-*"] },
    keep: ["~/Workspace/precious"],
  },
};

// The draft with apps.keep set.
const keeping = (draft: Config, keep: ReadonlyArray<string>): Config => ({
  ...draft,
  apps: { ...draft.apps, keep },
});

const candidates = [
  {
    path: `${HOME}/Workspace`,
    repos: 3,
    idle: 2,
    folders: [
      { path: `${HOME}/Workspace/tutorials`, repos: 2, idle: 2 },
      { path: `${HOME}/Workspace/misc`, repos: 1, idle: 0 },
    ],
  },
  { path: `${HOME}/Documents`, repos: 1, idle: 0, folders: [] },
];

const rowSet = (c: Config) => folderRows(c).map((row) => `${row.rule} ${row.path}`);

// Changing a row's rule and back leaves the same rows.
const roundTrips = (row: FolderRow, rule: Rule) => {
  const there = withRule(config, row, rule);
  const moved = folderRows(there).find((entry) => entry.path === row.path);
  const back = moved === undefined ? there : withRule(there, moved, row.rule);
  assert.deepEqual(rowSet(back), rowSet(config));
};

describe("folder rows", () => {
  test("each list is a rule, and rows sort by path", () => {
    assert.deepEqual(rowSet(config), [
      "clean ~/.local/share/opencode/worktree",
      "archive ~/Workspace",
      "keep ~/Workspace/precious",
      "trash ~/Workspace/tutorials/**",
    ]);
  });

  test("a rule change moves the entry between lists and leaves the rest", () => {
    const row = { path: "~/Workspace/precious", rule: "keep" as const };
    const moved = withRule(config, row, "trash");
    assert.deepEqual(moved.repos.keep, []);
    assert.deepEqual(moved.repos.delete.paths, [
      "~/Workspace/tutorials/**",
      "~/Workspace/precious",
    ]);
    assert.deepEqual(moved.repos.roots, config.repos.roots);
    assert.deepEqual(moved.repos.delete.names, config.repos.delete.names);
  });

  test("archive and clean differ only in repos.archive_roots", () => {
    const cleaned = withRule(config, { path: "~/Workspace", rule: "archive" }, "clean");
    assert.deepEqual(cleaned.repos.roots.toSorted(), config.repos.roots.toSorted());
    assert.deepEqual(cleaned.repos.archive_roots, []);
    const back = withRule(cleaned, { path: "~/Workspace", rule: "clean" }, "archive");
    assert.deepEqual(back.repos.archive_roots, ["~/Workspace"]);
  });

  test("a glob never becomes a scan root, and a row needs a path", () => {
    const glob = { path: "~/Workspace/tutorials/**", rule: "trash" as const };
    assert.equal(withRule(config, glob, "archive"), config);
    assert.equal(withRow(config, { path: "~/x/**", rule: "clean" }), config);
    assert.equal(withRow(config, { path: "relative/path", rule: "trash" }), config);
  });

  test("adding a row twice adds it once", () => {
    const row = { path: "~/Workspace/old/**", rule: "trash" as const };
    assert.deepEqual(withRow(withRow(config, row), row), withRow(config, row));
  });

  test("any row's rule can be changed and changed back without loss", () => {
    const rules: ReadonlyArray<Rule> = ["archive", "clean", "trash", "keep"];
    check(property(constantFrom(...folderRows(config)), constantFrom(...rules), roundTrips));
  });

  test("removing a row removes only it", () => {
    const removed = withoutRow(config, { path: "~/Workspace", rule: "archive" });
    assert.deepEqual(
      rowSet(removed),
      rowSet(config).filter((row) => row !== "archive ~/Workspace"),
    );
  });
});

describe("found folders", () => {
  const found = foundFolders(candidates);

  test("a row shows what was found at its folder, also through a /** glob", () => {
    assert.equal(foundAt("~/Workspace/tutorials/**", found, HOME)?.repos, 2);
    assert.equal(foundAt("~/Workspace", found, HOME)?.idle, 2);
    assert.equal(foundAt("~/Elsewhere", found, HOME), undefined);
  });

  test("suggestions: home folders as scan roots, folders inside as globs, minus the table", () => {
    assert.deepEqual(
      suggestions(config, found, HOME).map((row) => `${row.rule} ${row.path}`),
      ["trash ~/Workspace/misc/**", "archive ~/Documents"],
    );
  });

  test("the first config scans what was picked and archives what was picked for it", () => {
    const first = firstConfig([
      { path: "~/Workspace", rule: "archive" },
      { path: "~/.local/share/opencode/worktree", rule: "clean" },
    ]);
    assert.deepEqual(first.repos.roots, ["~/Workspace", "~/.local/share/opencode/worktree"]);
    assert.deepEqual(first.repos.archive_roots, ["~/Workspace"]);
  });
});

const app = (bundleId: string, extra: Partial<AppView> = {}): AppView => ({
  bundleId,
  name: bundleId.split(".").at(-1) ?? bundleId,
  path: `/Applications/${bundleId}.app`,
  lastUsed: null,
  modified: 0,
  bytes: 0,
  icon: null,
  kept: null,
  unused: false,
  ...extra,
});

describe("apps", () => {
  test("apps.keep holds bundle ids exactly: case matters, and a name is not one", () => {
    const kept = withConfigKeptApp(
      keeping(config, ["com.figma.Desktop"]),
      "com.tinyspeck.slackmacgap",
      true,
    );
    assert.equal(isConfigKeptApp(kept, "com.figma.Desktop"), true);
    assert.equal(isConfigKeptApp(kept, "com.figma.desktop"), false);
    assert.equal(isConfigKeptApp(kept, "Figma"), false);
    // Unkeeping removes only the exact id; another case is another app.
    const other = withConfigKeptApp(kept, "COM.FIGMA.DESKTOP", false);
    assert.deepEqual(other.apps.keep, kept.apps.keep);
    assert.deepEqual(withConfigKeptApp(kept, "com.figma.Desktop", false).apps.keep, [
      "com.tinyspeck.slackmacgap",
    ]);
    // Keeping twice keeps once.
    assert.deepEqual(withConfigKeptApp(kept, "com.figma.Desktop", true).apps.keep, [
      "com.tinyspeck.slackmacgap",
      "com.figma.Desktop",
    ]);
  });

  test("the default config keeps no apps", () => {
    assert.deepEqual(DEFAULT_CONFIG.apps.keep, []);
  });

  test("the draft's apps.keep decides before a hold; a hold shows with its end", () => {
    const held = app("com.example.Held", { kept: { _tag: "Hold", origin: "Gui", until: 99 } });
    const both = keeping(config, ["com.example.Held"]);
    assert.deepEqual(appKeepOf(both, held), { _tag: "Config" });
    assert.deepEqual(appKeepOf(config, held), { _tag: "Hold", until: 99 });
    // Saved in apps.keep but taken out of the draft: not kept, until saved or put back.
    const saved = app("com.example.Saved", { kept: { _tag: "Config" } });
    assert.deepEqual(appKeepOf(config, saved), { _tag: "None" });
  });

  test("by default unused and kept apps show, held ones too; all on request", () => {
    const apps = [
      app("com.example.Unused", { unused: true }),
      app("com.example.Used"),
      app("com.example.Held", { kept: { _tag: "Hold", origin: "Decision", until: null } }),
      app("com.example.Config"),
    ];
    const withConfig = keeping(config, ["com.example.Config"]);
    assert.deepEqual(
      shownApps(withConfig, apps, false).map((one) => one.bundleId),
      ["com.example.Unused", "com.example.Held", "com.example.Config"],
    );
    assert.equal(shownApps(withConfig, apps, true).length, 4);
  });

  test("apps.keep entries no installed app has are kept elsewhere", () => {
    const withConfig = keeping(config, ["com.example.Gone", "com.example.Here"]);
    assert.deepEqual(keptElsewhere(withConfig, [app("com.example.Here")]), ["com.example.Gone"]);
    // Matching is by exact bundle id, not by name or case.
    assert.deepEqual(keptElsewhere(withConfig, [app("com.example.here")]), [
      "com.example.Gone",
      "com.example.Here",
    ]);
  });
});

test("words", () => {
  assert.equal(human(500), "500 B");
  assert.equal(human(1536), "1.5 KB");
  const now = 1_000 * 86_400;
  assert.equal(ago(now - 100, now), "today");
  assert.equal(ago(now - 86_400, now), "yesterday");
  assert.equal(ago(now - 10 * 86_400, now), "10 days ago");
  assert.equal(ago(now - 120 * 86_400, now), "4 months ago");
});
