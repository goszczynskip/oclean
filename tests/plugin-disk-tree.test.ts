// The Disk panel's one item model, as pure models: every driver's items as
// owners → layers → leaves (a repository's worktrees with their branch and
// pull request, the branches without a worktree, an app's actions), whole
// removals without rows that take what they remove (counted once, never a
// branch on its remote), each owner's depth stops (the server's only), the
// owner's checkbox at its stop and "mixed" once a leaf below changes, "could
// free" following the current stop, a worktree's own segment (its own server
// stops), nothing picked in advance, and what Clean sends. The laws behind
// these are tests/oracles/selection.oracle.test.ts; these are their named
// cases.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { MeasureItem } from "../plugin/src/rpc.ts";
import { confirmSectionOf, requestOf } from "../plugin/src/gui/disk/cleanModel.ts";
import { categoryTree } from "../plugin/src/gui/disk/tree/build.ts";
import {
  bottomBarOf,
  categoryCould,
  chosenOf,
  nodeFigure,
  READING_HINT,
} from "../plugin/src/gui/disk/tree/figures.ts";
import {
  canPutIn,
  mostOf,
  EMPTY_PICK,
  ownerMode,
  selectedBytes,
  setStop,
} from "../plugin/src/gui/disk/tree/pick.ts";
import {
  categoryState,
  nodeState,
  setWorktreeStop,
  toggleCategory,
  toggleNode,
  worktreeStopOf,
} from "../plugin/src/gui/disk/tree/ticks.ts";
import { leavesOf, shownChildren, type TreeNode } from "../plugin/src/gui/disk/tree/types.ts";
import { GB } from "../src/text/bytes.ts";
import {
  action,
  app,
  base,
  FEAT,
  find,
  group,
  ids,
  leaf,
  node,
  options,
  rootOf,
  served,
  servedRepo,
  treeOf,
} from "./support/diskTree.ts";

const repos = treeOf([servedRepo]);
const owner = rootOf(repos);

describe("a repository as a tree", () => {
  test("worktrees with something to take, layers, and the branches without a worktree last", () => {
    assert.deepEqual(
      shownChildren(owner).map((one) => one.label),
      ["gc", `worktree:${FEAT}`, "Branches without a worktree"],
    );
    const feat = group(owner, `worktree:${FEAT}`);
    assert.equal(feat.role, "Worktree");
    // Its removal has no row; its dependencies are a leaf named as the node.
    assert.deepEqual(
      shownChildren(feat).map((one) => one.label),
      ["node_modules (pnpm)", "dist", "branch:feat"],
    );
    assert.equal(leaf(feat, "deps").whole, false);
    assert.deepEqual(feat.branch?.pr, { number: 42, state: "merged", url: "u" });
    assert.equal(feat.dirty, 1);
    const spike = leaf(owner, "delete-spike");
    assert.deepEqual([spike.label, spike.branch?.location], ["spike", "local"]);
  });

  test("a node's bytes are its claims' and its children's; what only reports is left out", () => {
    assert.equal(owner.bytes, 1200);
    assert.equal(group(owner, `worktree:${FEAT}`).bytes, 900);
    assert.ok(leavesOf(owner).every((one) => one.id !== "notice"));
  });

  test("removing the worktree takes its layers; the branch on its remote never", () => {
    assert.deepEqual(leaf(owner, "deps").takenBy, ["remove-feat"]);
    assert.deepEqual(leaf(owner, "build").takenBy, ["remove-feat"]);
    assert.deepEqual(leaf(owner, "delete-remote").takenBy, []);
    // The local branch is the repository's, not the worktree's.
    assert.deepEqual(leaf(owner, "delete-feat").takenBy, []);
  });

  test("the owner's stops are the server's, and a worktree's its node's own", () => {
    assert.deepEqual(
      owner.stops.map((stop) => [stop.label, [...stop.actions], stop.frees]),
      (servedRepo.stops ?? []).map((stop) => [stop.label, stop.actions, stop.frees]),
    );
    const feat = group(owner, `worktree:${FEAT}`);
    assert.deepEqual(
      feat.stops.map((stop) => [stop.id, [...stop.actions], stop.whole]),
      [
        // An active worktree's build is not due: no stop takes it (S1).
        ["Safe", ["deps"], false],
        ["Whole", ["remove-feat"], true],
      ],
    );
    // A layer has none.
    assert.deepEqual(group(owner, "Branches without a worktree").stops, []);
  });

  test("a stop names only the actions the owner has; a stop that loses data is no whole removal", () => {
    const sent = {
      ...servedRepo,
      stops: [
        {
          id: "Safe" as const,
          label: "Safe",
          actions: ["gc", "gone"],
          whole: false,
          wholeAction: null,
          destructive: false,
          frees: 0,
          freesComplete: true,
          blocked: null,
        },
        {
          id: "Deeper" as const,
          label: "Merged & idle",
          actions: ["gc", "remove-feat"],
          whole: false,
          wholeAction: null,
          destructive: true,
          frees: 0,
          freesComplete: true,
          blocked: null,
        },
      ],
    };
    const stops = rootOf(treeOf([sent])).stops;
    assert.deepEqual(
      stops.map((stop) => [stop.label, [...stop.actions], stop.destructive, stop.whole]),
      [
        ["Safe", ["gc"], false, false],
        ["Merged & idle", ["gc", "remove-feat"], true, false],
      ],
    );
  });
});

describe("apps, and owners without a graph", () => {
  const spotify = app("spotify", "Spotify", { keepable: true });
  const apps = treeOf([spotify]);
  const shown = rootOf(apps);

  test("an app keeps its row, its bundle and Ignore; uninstalling has no row of its own", () => {
    assert.equal(shown.bundle, "/Applications/Spotify.app");
    assert.equal(shown.ignoreKey, "spotify");
    assert.equal(rootOf(treeOf([app("leftover", "Leftover")])).ignoreKey, null);
    assert.deepEqual(
      shownChildren(shown).map((one) => one.label),
      ["Clear caches", "Clear offline copies"],
    );
    assert.deepEqual(
      shown.stops.map((stop) => [stop.label, stop.whole, stop.destructive]),
      [
        ["Safe", false, false],
        ["Deeper", false, false],
        ["Delete app", true, true],
      ],
    );
  });

  test("an owner whose one action is every stop it has stands as a leaf; kept ones go to the Kept group", () => {
    const uv = served(
      base({
        category: "Packages",
        key: "packageManagers/uv",
        label: "uv cache",
        actions: [action("uv-clean", null, { kind: "ClearCache", frees: 5 })],
      }),
      "packageManagers",
    );
    const [root] = treeOf([uv]).roots;
    assert.deepEqual([root?._tag, root?.label], ["Leaf", "uv cache"]);
    const kept = {
      by: "Config",
      reason: "kept by apps.keep in config.json",
      listed: true,
    } as const;
    const keeping = categoryTree("Apps", [spotify], { ...options, keptOf: () => kept });
    assert.deepEqual(keeping.roots, []);
    assert.deepEqual(
      keeping.kept.map((one) => [one.label, one.kept?.reason, one.ignoreKey]),
      [[spotify.label, kept.reason, null]],
    );
  });

  test("one action the server put in no stop keeps its owner's row, never ticked with a category", () => {
    const volume = served(
      base({
        category: "Docker",
        key: "docker/desktop",
        label: "Docker Desktop",
        actions: [action("vol", null, { kind: "RemoveVolume", frees: 5, preselect: false })],
      }),
      "docker",
    );
    const tree = treeOf([volume]);
    assert.equal(tree.roots[0]?._tag, "Group");
    assert.equal(toggleCategory(EMPTY_PICK, tree).sel.size, 0);
  });

  test("an app that only reports has nothing to take and no row", () => {
    const quiet = app("q", "Quiet", { actions: [action("q:n", null, { effect: "ReportOnly" })] });
    assert.deepEqual(treeOf([quiet]).roots, []);
  });
});

// An idle repository: the archive made before it goes and `git gc` sit on
// the repository itself and free nothing they can tell; its only stop removes
// it (archive, then the original), unless something is due.
const OLD = "/w/old";
const idle = (due: boolean): MeasureItem =>
  served(
    base({
      category: "Repos",
      key: `repos/${OLD}`,
      label: "old",
      path: OLD,
      bytes: 900,
      nodes: [
        node("repo", null, { _tag: "Repo" }),
        {
          ...node(`worktree:${OLD}`, "repo", {
            _tag: "Worktree",
            path: OLD,
            main: true,
            branch: "main",
            dirty: 0,
          }),
          label: "main checkout",
        },
        node(`dependencies:${OLD}#pnpm`, `worktree:${OLD}`, { _tag: "Dependencies", tool: "pnpm" }),
      ],
      actions: [
        action("archive", "repo", {
          kind: "Archive",
          node: { id: "repo", whole: false },
          frees: 0,
          due,
        }),
        action("gc", "repo", {
          kind: "GitGc",
          node: { id: "repo", whole: false },
          frees: null,
          due,
        }),
        action("trash", "repo", {
          kind: "TrashOriginal",
          frees: 500,
          risk: "Medium",
          preselect: false,
          due,
        }),
        action("old-deps", `dependencies:${OLD}#pnpm`, {
          kind: "RemoveDependencies",
          frees: 300,
          preselect: false,
          due,
        }),
      ],
    }),
    "repos",
  );

const leafIds = (at: TreeNode) => leavesOf(at).map((one) => one.id);

describe("what an owner does to itself that frees nothing it can tell", () => {
  test("the archive and git gc have no rows; the stops that take them still do", () => {
    const old = rootOf(treeOf([idle(false)]));
    const rows = shownChildren(old).flatMap((child) => leafIds(child));
    assert.ok(!rows.includes("archive") && !rows.includes("gc"), `rows: ${rows.join(", ")}`);
    assert.deepEqual([leaf(old, "archive").rides, leaf(old, "gc").rides], [true, true]);
    // A layer's own zero-byte removal keeps its row (a branch's deletion).
    assert.equal(leaf(owner, "delete-feat").rides, false);
  });

  // B1: the engine's rule wins: the archive on the repository is not taken by
  // the removal on the same node, so Remove repo sends both.
  test("Remove repo sends the archive and the original, as the server runs them", () => {
    const tree = treeOf([idle(false)]);
    const old = rootOf(tree);
    assert.deepEqual(
      old.stops.map((stop) => stop.label),
      ["Remove repo"],
    );
    const removed = setStop(EMPTY_PICK, old, 0);
    assert.deepEqual(ids(chosenOf(removed, [tree])), ["archive", "trash"]);
    assert.equal(leaf(old, "archive").takenBy.length, 0);
  });

  test("an owner whose only stop is its whole removal: no checkbox or category tick removes it", () => {
    const tree = treeOf([idle(false)]);
    const old = rootOf(tree);
    assert.equal(canPutIn(old), false);
    assert.equal(toggleNode(EMPTY_PICK, old, old).sel.size, 0);
    assert.equal(toggleCategory(EMPTY_PICK, tree).sel.size, 0);
    // Its segment picks the removal; its checkbox then takes it out again.
    const removed = setStop(EMPTY_PICK, old, 0);
    assert.equal(ownerMode(removed, old), "stop");
    const out = toggleNode(removed, old, old);
    assert.equal(out.sel.size, 0);
    // Out again, its checkbox never puts it back in whole.
    assert.equal(toggleNode(out, old, old).sel.size, 0);
    // A row ticked by hand is kept when the category is ticked, and the
    // owner's checkbox takes it out.
    const byHand = toggleNode(EMPTY_PICK, leaf(old, "old-deps"), old);
    assert.deepEqual([...toggleCategory(byHand, tree).sel], ["old-deps"]);
    assert.equal(nodeState(byHand, old, old), "some");
    assert.equal(toggleNode(byHand, old, old).sel.size, 0);
  });

  test("the checkbox puts an owner in at its first stop that is not its whole removal", () => {
    const old = rootOf(treeOf([idle(true)]));
    assert.deepEqual([...toggleNode(EMPTY_PICK, old, old).sel].toSorted(), ["gc", "old-deps"]);
  });

  // D1: what only its tool knows is the least it frees: "≥".
  test("a stop that frees what only a tool knows reads at least", () => {
    const tree = treeOf([idle(true)]);
    const old = rootOf(tree);
    assert.equal(old.stops[0]?.complete, false);
    assert.equal(bottomBarOf(EMPTY_PICK, [tree]).button, "Clean 0 of ≥ 1 MB");
    const safe = setStop(EMPTY_PICK, old, 0);
    assert.equal(bottomBarOf(safe, [tree]).button, "Clean ≥ 1 of ≥ 1 MB");
    assert.deepEqual(nodeFigure(safe, old, old), {
      _tag: "Of",
      selected: 300,
      could: 500,
      atLeast: { selected: true, total: true },
    });
  });
});

describe("picking", () => {
  const apps = treeOf([app("spotify", "Spotify"), app("slack", "Slack")]);
  const spotify = group(apps.roots[1] ?? assert.fail("two apps"), "Spotify");

  test("nothing is picked in advance: Clean is disabled at 0 of what could be freed", () => {
    const bar = bottomBarOf(EMPTY_PICK, [apps]);
    assert.equal(bar.enabled, false);
    assert.equal(bar.button, "Clean 0 of 14.0 GB");
    assert.equal(categoryState(EMPTY_PICK, apps), "none");
  });

  test("until every category is read, Clean names no total rather than a partial one", () => {
    const reading = bottomBarOf(EMPTY_PICK, null);
    assert.equal(reading.button, "Clean");
    assert.equal(reading.hint, READING_HINT);
    assert.equal(reading.enabled, false);
    // Once read, the total covers every category, whichever are expanded.
    const other = treeOf([app("slack", "Slack")]);
    assert.equal(bottomBarOf(EMPTY_PICK, [apps, other]).button, "Clean 0 of 21.0 GB");
  });

  test("the owner's checkbox puts it in at its stop; a change below makes it mixed; a stop resets", () => {
    const on = toggleNode(EMPTY_PICK, spotify, spotify);
    assert.deepEqual([...on.sel], ["spotify:caches"]);
    assert.equal(ownerMode(on, spotify), "stop");
    const byHand = toggleNode(on, leaf(spotify, "spotify:offline"), spotify);
    assert.equal(ownerMode(byHand, spotify), "mixed");
    assert.equal(nodeState(byHand, spotify, spotify), "some");
    const reset = setStop(byHand, spotify, 0);
    assert.deepEqual([...reset.sel], ["spotify:caches"]);
    assert.equal(toggleNode(reset, spotify, spotify).sel.size, 0);
  });

  // Owner decision 2026-12-05: Y is the most the row frees by any of its
  // ways, its whole removal included, whatever is picked.
  test("could free is the most by any way, whatever the stop; a whole removal takes its parts, counted once", () => {
    assert.equal(mostOf(spotify).bytes, 7 * GB);
    assert.deepEqual(nodeFigure(EMPTY_PICK, spotify, spotify), {
      _tag: "Of",
      selected: 0,
      could: 7 * GB,
      atLeast: { selected: false, total: false },
    });
    const gone = setStop(EMPTY_PICK, spotify, 2);
    assert.equal(selectedBytes(gone, spotify), 7 * GB);
    assert.deepEqual(nodeFigure(gone, spotify, leaf(spotify, "spotify:caches")), {
      _tag: "Included",
    });
    assert.equal(nodeState(gone, leaf(spotify, "spotify:caches"), spotify), "all");
    assert.deepEqual(
      chosenOf(gone, [apps]).map((one) => [one.id, one.destructive]),
      [["spotify:uninstall", true]],
    );
  });

  test("the bottom bar: what is picked in words, and Clean X of the most it could free", () => {
    const picked = setStop(
      setStop(EMPTY_PICK, spotify, 2),
      rootOf(treeOf([app("slack", "Slack")])),
      0,
    );
    const bar = bottomBarOf(picked, [apps]);
    assert.equal(bar.hint, "2 items in 1 category");
    assert.equal(bar.forGood, 1);
    assert.equal(bar.button, "Clean 9.0 of 14.0 GB");
    assert.ok(bar.enabled && bar.picked);
  });

  test("a category's checkbox puts every owner in at its stop, and clears them again", () => {
    const all = toggleCategory(EMPTY_PICK, apps);
    assert.equal(categoryState(all, apps), "all");
    assert.equal(categoryCould(apps), 14 * GB);
    assert.equal(toggleCategory(all, apps).sel.size, 0);
  });

  // B2: what Delete app takes reads "included", is never sent apart, and
  // counts once.
  test("a row under a ticked whole removal is included: not sent, not counted again", () => {
    const deeper = setStop(EMPTY_PICK, spotify, 1);
    const offline = leaf(spotify, "spotify:offline");
    assert.ok(deeper.sel.has(offline.id));
    const gone = setStop(deeper, spotify, 2);
    const byHand = toggleNode(gone, offline, spotify);
    assert.deepEqual(nodeFigure(byHand, spotify, offline), { _tag: "Included" });
    assert.deepEqual(ids(chosenOf(byHand, [apps])), ["spotify:uninstall"]);
    assert.equal(selectedBytes(byHand, spotify), 7 * GB);
  });
});

describe("a worktree's own segment and the layers outside the stop", () => {
  const feat = group(owner, `worktree:${FEAT}`);
  const SAFE = 0;
  const REMOVE = 1;

  test("removing the worktree takes its dependencies and build output: included, counted once", () => {
    const removed = setWorktreeStop(EMPTY_PICK, feat, REMOVE);
    assert.equal(worktreeStopOf(removed, feat), REMOVE);
    assert.equal(nodeState(removed, feat, owner), "all");
    assert.deepEqual(nodeFigure(removed, owner, leaf(feat, "deps")), { _tag: "Included" });
    assert.equal(selectedBytes(removed, feat), 900);
  });

  // B5: its Safe is its node's server Safe stop: never the branch it has
  // checked out, nor that branch on its remote.
  test("its Safe is exactly the server's Safe stop of the worktree", () => {
    const removed = setWorktreeStop(EMPTY_PICK, feat, REMOVE);
    const back = setWorktreeStop(removed, feat, SAFE);
    assert.deepEqual([...back.sel].toSorted(), ["deps"]);
    assert.equal(worktreeStopOf(back, feat), SAFE);
    const branch = toggleNode(back, leaf(feat, "delete-feat"), owner);
    assert.equal(worktreeStopOf(branch, feat), null);
  });

  test("a worktree the server gave no Safe stop offers its removal alone", () => {
    const bare = served(
      {
        ...servedRepo,
        actions: (servedRepo.actions ?? []).filter(
          (one) => one.id !== "deps" && one.id !== "build",
        ),
      },
      "repos",
    );
    const lone = rootOf(treeOf([bare]));
    const wt = find(lone, `worktree:${FEAT}`);
    assert.equal(wt?._tag, "Group");
    assert.deepEqual(wt?._tag === "Group" ? wt.stops.map((stop) => stop.id) : [], ["Whole"]);
  });

  // Owner decision 2026-12-05: one format on every row, X of the most it
  // could free, whatever the stop ("0 B" beside "0 of 0 MB" was two).
  test("a layer outside the owner's stop reads X of Y as every row does", () => {
    const safe = setStop(EMPTY_PICK, owner, 0);
    const branches = group(owner, "Branches without a worktree");
    assert.deepEqual(nodeFigure(safe, owner, branches), {
      _tag: "Of",
      selected: 0,
      could: 0,
      atLeast: { selected: false, total: false },
    });
  });
});

describe("what Clean sends", () => {
  const picked = toggleNode(
    toggleNode(EMPTY_PICK, leaf(owner, "deps"), owner),
    leaf(owner, "delete-remote"),
    owner,
  );
  const chosen = chosenOf(picked, [repos]);

  test("a Destructive pick is listed apart, and goes only once confirmed", () => {
    assert.deepEqual(ids(confirmSectionOf(chosen).destructive), ["delete-remote"]);
    assert.deepEqual(requestOf(chosen, false), {
      select: ["deps"],
      confirmDestructive: [],
      discardChanges: false,
    });
    assert.deepEqual(requestOf(chosen, true), {
      select: ["deps", "delete-remote"],
      confirmDestructive: ["delete-remote"],
      discardChanges: true,
    });
  });

  test("what a ticked whole removal takes is not sent again", () => {
    const removed = setWorktreeStop(picked, group(owner, `worktree:${FEAT}`), 1);
    assert.deepEqual(ids(chosenOf(removed, [repos])), ["remove-feat", "delete-remote"]);
  });
});
