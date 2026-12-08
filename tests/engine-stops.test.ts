// An owner's depth stops, derived from what its driver offered (one
// definition, engine/stops.ts): which actions each stop takes, driver by
// driver; what is never part of a stop; a whole removal as the deepest stop;
// a worktree's own stops; what a stop frees, each byte once.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { OwnerNode } from "../src/engine/graph.ts";
import { NodeId } from "../src/engine/ids.ts";
import { type StopAction, stopNamed, stopsOf } from "../src/engine/stops.ts";

const action = (id: string, fields: Partial<StopAction> = {}): StopAction => ({
  id,
  kind: id,
  mode: "Default",
  alternativeOf: null,
  preselect: false,
  safety: "Safe",
  reportOnly: false,
  frees: 100,
  node: null,
  due: true,
  hint: null,
  ...fields,
});

const ids = (stops: ReturnType<typeof stopsOf>) =>
  stops.stops.map((stop) => [stop.id, stop.label, [...stop.actions].toSorted()]);

describe("an app's stops", () => {
  const app = [
    action("ClearCaches", { preselect: true, frees: 300 }),
    action("ClearOfflineCaches", { frees: 200 }),
    action("RemoveOldVersions", { frees: 50 }),
    action("ResetApp", { safety: "Destructive" }),
    action("Uninstall", {
      mode: "Deeper",
      alternativeOf: "ClearCaches",
      safety: "Destructive",
      frees: 1_000,
      node: { id: NodeId.make("app"), whole: true },
    }),
    action("Notice", { reportOnly: true }),
  ];

  test("Safe clears caches; Deeper adds offline copies and old versions; Delete app uninstalls", () => {
    assert.deepEqual(ids(stopsOf("appFootprint", app, [])), [
      ["Safe", "Safe", ["ClearCaches"]],
      ["Deeper", "Deeper", ["ClearCaches", "ClearOfflineCaches", "RemoveOldVersions"]],
      ["Whole", "Delete app", ["Uninstall"]],
    ]);
  });

  test("the reset and a notice are never part of a stop", () => {
    const all = new Set(stopsOf("appFootprint", app, []).stops.flatMap((stop) => stop.actions));
    assert.ok(!all.has("ResetApp") && !all.has("Notice"));
  });

  test("the whole removal says so and is Destructive; the others are not", () => {
    const [safe, deeper, whole] = stopsOf("appFootprint", app, []).stops;
    assert.deepEqual(
      [safe?.whole, deeper?.whole, whole?.whole, whole?.wholeAction],
      [false, false, true, "Uninstall"],
    );
    assert.deepEqual(
      [safe?.destructive, deeper?.destructive, whole?.destructive],
      [false, false, true],
    );
    assert.deepEqual([safe?.frees, deeper?.frees, whole?.frees], [300, 550, 1_000]);
  });

  test("an app with nothing but its uninstall has that one stop", () => {
    const only = stopsOf("appFootprint", [app[4] as StopAction], []);
    assert.deepEqual(ids(only), [["Whole", "Delete app", ["Uninstall"]]]);
  });

  test("an app with caches only has one stop: Deeper would take the same", () => {
    assert.deepEqual(ids(stopsOf("appFootprint", [app[0] as StopAction], [])), [
      ["Safe", "Safe", ["ClearCaches"]],
    ]);
  });
});

const node = (id: string, parent: string | null, facts: OwnerNode["facts"]): OwnerNode => ({
  id: NodeId.make(id),
  parent: parent === null ? null : { _tag: "Node", id: NodeId.make(parent) },
  label: id,
  facts,
});

const at = (id: string, whole = true) => ({ node: { id: NodeId.make(id), whole } });

const stopRows = (stops: ReturnType<typeof stopsOf>["nodes"][number]["stops"]) =>
  stops.map((stop) => [stop.id, stop.label, stop.actions]);

describe("a repository's stops", () => {
  const nodes = [
    node("repo", null, { _tag: "Repo" }),
    node("wt:main", "repo", {
      _tag: "Worktree",
      path: "/r" as never,
      main: true,
      branch: "main",
      dirty: 0,
    }),
    node("wt:feat", "repo", {
      _tag: "Worktree",
      path: "/f" as never,
      main: false,
      branch: "feat",
      dirty: 3,
    }),
    node("deps:main", "wt:main", { _tag: "Dependencies", tool: "pnpm" }),
    node("deps:feat", "wt:feat", { _tag: "Dependencies", tool: "pnpm" }),
    node("build:feat", "wt:feat", { _tag: "BuildArtifacts" }),
    node("branch:feat", "repo", {
      _tag: "Branch",
      name: "feat",
      pr: null,
      upstream: "origin/feat",
      pushed: true,
    }),
    node("remote:feat", "branch:feat", { _tag: "RemoteBranch", remote: "origin", name: "feat" }),
  ];
  const repo = [
    action("RemoveArtifacts", { due: false, frees: 40, ...at("build:feat") }),
    action("RemoveDependencies", { due: false, frees: 300, ...at("deps:main") }),
    action("RemoveDependencies#feat", {
      kind: "RemoveDependencies",
      due: true,
      frees: 500,
      ...at("deps:feat"),
    }),
    action("RemoveWorktree", { due: true, safety: "Destructive", frees: 900, ...at("wt:feat") }),
    action("DeleteLocalBranch", { due: true, frees: 0, ...at("branch:feat") }),
    action("DeleteRemoteBranch", { due: false, frees: 0, ...at("remote:feat") }),
    action("TrashIgnored", { safety: "Destructive", frees: 70, ...at("wt:feat", false) }),
    action("Archive", { frees: 0, ...at("repo", false) }),
    action("TrashOriginal", { frees: 2_000, ...at("repo") }),
  ];

  test("Safe: an idle worktree's layers (an active one's builds are not: S1); Merged & idle adds what is due", () => {
    assert.deepEqual(ids(stopsOf("repos", repo, nodes)), [
      ["Safe", "Safe", ["RemoveDependencies#feat"]],
      [
        "Deeper",
        "Merged & idle",
        ["DeleteLocalBranch", "RemoveDependencies#feat", "RemoveWorktree"],
      ],
      ["Whole", "Remove repo", ["Archive", "TrashOriginal"]],
    ]);
  });

  test("an active worktree's dependencies and builds, ignored files and an offered remote branch are own picks", () => {
    const all = new Set(stopsOf("repos", repo, nodes).stops.flatMap((stop) => stop.actions));
    for (const id of [
      "RemoveArtifacts",
      "RemoveDependencies",
      "TrashIgnored",
      "DeleteRemoteBranch",
    ]) {
      assert.ok(!all.has(id), id);
    }
  });

  test("a worktree removed whole counts its dependencies and build output once", () => {
    const deeper = stopsOf("repos", repo, nodes).stops[1];
    assert.equal(deeper?.frees, 900);
    assert.equal(deeper?.destructive, true);
  });

  test("a worktree has its own stops: Safe below it, and its removal", () => {
    const own = stopsOf("repos", repo, nodes).nodes;
    assert.deepEqual(
      own.map((one) => [one.node, stopRows(one.stops)]),
      [
        [
          "wt:feat",
          [
            ["Safe", "Safe", ["RemoveDependencies#feat"]],
            ["Whole", "Remove worktree", ["RemoveWorktree"]],
          ],
        ],
      ],
    );
    assert.deepEqual(stopNamed(stopsOf("repos", repo, nodes), "Whole", "wt:feat")?.actions, [
      "RemoveWorktree",
    ]);
    assert.equal(stopNamed(stopsOf("repos", repo, nodes), "Whole", "wt:main"), null);
  });
});

describe("a container engine's stops", () => {
  const engine = [
    action("PruneDanglingImages", { preselect: true, frees: 100 }),
    action("PruneBuildCache", { frees: 200 }),
    action("PruneUnusedImages", { frees: 900 }),
    action("RemoveImage#a", { kind: "RemoveImage", due: false, frees: 300 }),
    action("RemoveContainer#c", { kind: "RemoveContainer", due: false, frees: 0 }),
    action("RemoveVolume#v", { kind: "RemoveVolume", due: false, safety: "Destructive" }),
    action("DeleteInstance", { safety: "Destructive", frees: 5_000 }),
  ];

  test("Safe: dangling images and build cache; All unused: each unused image and stopped container", () => {
    assert.deepEqual(ids(stopsOf("docker", engine, [])), [
      ["Safe", "Safe", ["PruneBuildCache", "PruneDanglingImages"]],
      [
        "Deeper",
        "All unused",
        ["PruneBuildCache", "PruneDanglingImages", "RemoveContainer#c", "RemoveImage#a"],
      ],
      ["Whole", "Delete VM", ["DeleteInstance"]],
    ]);
  });

  test("a volume is never part of a stop", () => {
    const all = stopsOf("docker", engine, []).stops.flatMap((stop) => stop.actions);
    assert.ok(!all.includes("RemoveVolume#v"));
  });

  test("where the engine did not list its images, the prune of unused ones stands for them", () => {
    const listless = engine.filter((one) => one.kind !== "RemoveImage");
    assert.ok(stopsOf("docker", listless, []).stops[1]?.actions.includes("PruneUnusedImages"));
  });
});

describe("other drivers", () => {
  test("Xcode: deleting a simulator replaces erasing it within a stop", () => {
    const xcode = [
      action("TrashDerivedData", { preselect: true }),
      action("EraseSimulator"),
      action("DeleteSimulator", {
        mode: "Deeper",
        alternativeOf: "EraseSimulator",
        safety: "Destructive",
      }),
    ];
    assert.deepEqual(ids(stopsOf("xcode", xcode, [])), [
      ["Safe", "Safe", ["TrashDerivedData"]],
      ["Deeper", "All unused", ["DeleteSimulator", "TrashDerivedData"]],
    ]);
  });

  test("Downloads: installers already opened, then everything idle (Destructive)", () => {
    const stops = stopsOf(
      "downloads",
      [
        action("TrashUsedInstaller", { preselect: true }),
        action("TrashIdleDownload", { safety: "Destructive" }),
      ],
      [],
    ).stops;
    assert.deepEqual(
      stops.map((stop) => [stop.label, stop.destructive]),
      [
        ["Safe", false],
        ["All", true],
      ],
    );
  });

  test("any other driver: what it ticks in advance is Safe, the rest Deeper", () => {
    const stops = stopsOf(
      "packageManagers",
      [action("Prune", { preselect: true, frees: 10 }), action("Clean", { frees: null })],
      [],
    ).stops;
    assert.deepEqual(ids({ stops, nodes: [] }), [
      ["Safe", "Safe", ["Prune"]],
      ["Deeper", "All", ["Clean", "Prune"]],
    ]);
    assert.deepEqual([stops[1]?.frees, stops[1]?.freesComplete], [10, false]);
  });

  test("an owner offering only notices has no stops", () => {
    assert.deepEqual(stopsOf("cloud", [action("Notice", { reportOnly: true })], []).stops, []);
  });
});
