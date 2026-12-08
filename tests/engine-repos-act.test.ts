// The repos driver after merged pull requests, as the old planner planned
// them, and every repos action checking again right before it runs, then
// doing exactly what it says.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { ALL } from "../src/domain/records.ts";
import { REMOTE_GONE } from "../src/engine/drivers/repos/execute.ts";
import { toStep } from "../src/engine/stepBridge.ts";
import {
  executeIn,
  fresh,
  HEAD,
  kinds,
  leftAlone,
  withheldRemovals,
  lists,
  merged,
  ofKind,
  project,
  pull,
  repo,
  sameAsBefore,
  sha,
  surveyed,
  verifyIn,
  worktree,
} from "./support/repos.ts";
import { DAY, START, WORKSPACE } from "./support/world.ts";

describe("repos driver: merged pull requests, as the old planner", () => {
  test("the worktree, the local branch and the remote branch, each waiting for consent", async () => {
    const env = await merged();
    const found = await sameAsBefore(
      env,
      "the worktree, the local branch and the remote branch, each waiting for consent",
    );
    assert.deepEqual(kinds(found), [
      "DeleteLocalBranch app",
      "DeleteRemoteBranch app",
      "RemoveWorktree app-feat",
    ]);
    const steps = found.proposals.filter((one) => one.effect._tag !== "ReportOnly");
    assert.ok(steps.every((one) => toStep(one)?.spec._tag === "DriverAction"));
    // The project's removal is withheld, with why (owner decision 2026-12-05).
    assert.deepEqual(
      withheldRemovals(found).map((one) => one.reason),
      ["has linked worktrees"],
    );
    assert.equal(ofKind(found, "DeleteRemoteBranch").risk, "External");
    const push = ofKind(found, "DeleteRemoteBranch").effect;
    assert.ok(
      push._tag === "ToolCommand" &&
        push.argv.includes(`--force-with-lease=refs/heads/feat:${HEAD}`),
    );
    await env.dispose();
  });

  test("left alone: commits after the merge, a stash, a dirty worktree; nothing without the host", async () => {
    const env = await merged();
    env.world.branches.get(repo)?.set("ahead", sha("c"));
    env.world.branches.get(repo)?.set("stashed", HEAD);
    env.world.stashes.set(repo, ["stashed"]);
    env.world.tools.mergedPulls.set(repo, [
      pull("feat", HEAD),
      pull("ahead", HEAD, 7),
      pull("stashed", HEAD, 9),
    ]);
    const dirty = env.world.repos.get(worktree);
    if (dirty !== undefined) dirty.dirty = true;
    const found = await sameAsBefore(
      env,
      "left alone: commits after the merge, a stash, a dirty worktree; nothing without the host",
    );
    assert.deepEqual(
      leftAlone(found).map((one) => one.reason),
      [
        "pull request #42 was merged, but its worktree has uncommitted or untracked files",
        "ahead has commits after pull request #7",
        "pull request #9 was merged, but stashed has a stash entry",
      ],
    );
    env.world.tools.pullRequests = { _tag: "Missing", hint: "install the GitHub CLI" };
    assert.deepEqual(
      kinds(
        await sameAsBefore(
          env,
          "left alone: commits after the merge, a stash, a dirty worktree; nothing without the host",
        ),
      ),
      [],
    );
    await env.dispose();
  });

  test("an idle worktree whose pull request was merged is removed once, as merged, in every scope", async () => {
    const env = await merged();
    const found = env.world.repos.get(worktree);
    if (found !== undefined) found.lastActivity = START - 60 * DAY;
    for (const scope of [
      ALL,
      project(repo),
      { _tag: "Worktree", path: AbsolutePath.make(worktree) } as const,
    ]) {
      const removals = (
        await sameAsBefore(
          env,
          "an idle worktree whose pull request was merged is removed once, as merged, in every scope",
          scope,
        )
      ).proposals.filter((one) => one.kind === "RemoveWorktree");
      assert.equal(removals.length, 1, scope._tag);
      const [removal] = removals;
      assert.notEqual(
        (removal?.facts as { mergedPr: unknown } | undefined)?.mergedPr ?? null,
        null,
      );
    }
    await env.dispose();
  });

  test("not the remote branch when repos.delete_remote_branches is off", async () => {
    const env = await merged();
    await env.setConfig({ repos: { delete_remote_branches: false } });
    assert.deepEqual(
      kinds(
        await sameAsBefore(env, "not the remote branch when repos.delete_remote_branches is off"),
      ),
      ["DeleteLocalBranch app", "RemoveWorktree app-feat"],
    );
    await env.dispose();
  });

  test("each checks again before it acts, then acts: worktree, local branch, remote branch", async () => {
    const env = await merged();
    const found = await surveyed(env);
    for (const kind of ["RemoveWorktree", "DeleteLocalBranch", "DeleteRemoteBranch"]) {
      const action = ofKind(found, kind);
      assert.deepEqual(await verifyIn(env, found, action), { _tag: "Go" }, kind);
      await executeIn(env, action);
    }
    assert.equal(env.world.repos.has(worktree), false);
    assert.deepEqual(env.world.branchLog, ["local feat", "origin feat"]);
    await env.dispose();
  });

  test("a branch moved since, or pushed to on the remote, stays; a remote branch gone is done without a push", async () => {
    const env = await merged();
    const found = await surveyed(env);
    env.world.branches.get(repo)?.set("feat", sha("d"));
    assert.deepEqual(await verifyIn(env, found, ofKind(found, "DeleteLocalBranch")), {
      _tag: "Stop",
      reasons: ["the branch moved since it was planned"],
    });
    env.world.branches.get(repo)?.set("feat", HEAD);
    env.world.remoteBranches.get(repo)?.set("feat", sha("e"));
    assert.deepEqual(await verifyIn(env, found, ofKind(found, "DeleteRemoteBranch")), {
      _tag: "Stop",
      reasons: ["the branch moved on origin since it was planned"],
    });
    env.world.remoteBranches.get(repo)?.delete("feat");
    const outcome = await executeIn(env, ofKind(found, "DeleteRemoteBranch"));
    assert.deepEqual(outcome, { freed: null, note: REMOTE_GONE });
    await env.dispose();
  });
});

describe("repos driver: idle steps check again and act", () => {
  test("build products are removed for good; a repository used since is left as it is", async () => {
    const env = await fresh((world) =>
      world.add(`${WORKSPACE}/web`, 40, START, { artifacts: [`${WORKSPACE}/web/node_modules`] }),
    );
    lists(env, { [`${WORKSPACE}/web`]: ["package.json", "node_modules"] });
    const found = await surveyed(env);
    // node_modules beside package.json, no lockfile: npm's dependencies.
    const removal = ofKind(found, "RemoveDependencies");
    const web = env.world.repos.get(`${WORKSPACE}/web`);
    if (web !== undefined) web.lastActivity = START;
    assert.deepEqual(await verifyIn(env, found, removal), {
      _tag: "Stop",
      reasons: ["it changed since it was planned"],
    });
    if (web !== undefined) web.lastActivity = START - 40 * DAY;
    assert.deepEqual(await verifyIn(env, found, removal), { _tag: "Go" });
    await executeIn(env, removal);
    assert.deepEqual(env.world.repos.get(`${WORKSPACE}/web`)?.artifacts, []);
    assert.deepEqual(env.world.trash, []);
    await executeIn(env, ofKind(found, "GitGc"));
    assert.deepEqual(env.world.gcs, [`${WORKSPACE}/web`]);
    await env.dispose();
  });

  test("the original goes only against an archive that verifies, and not once kept", async () => {
    const env = await fresh((world) => world.add(`${WORKSPACE}/old`, 120, START));
    const found = await surveyed(env);
    const trash = ofKind(found, "TrashOriginal");
    assert.deepEqual(await verifyIn(env, found, trash), {
      _tag: "Stop",
      reasons: ["it has no archive"],
    });
    await executeIn(env, ofKind(found, "Archive"));
    assert.deepEqual(await verifyIn(env, found, trash), { _tag: "Go" });
    await env.setConfig({ repos: { keep: [`~/Workspace/old`] } });
    assert.deepEqual(await verifyIn(env, found, trash), { _tag: "Stop", reasons: ["it is kept"] });
    await env.setConfig({ repos: { keep: [] } });
    await executeIn(env, trash);
    assert.deepEqual(env.world.trash, [`${WORKSPACE}/old`]);
    await env.dispose();
  });
});
