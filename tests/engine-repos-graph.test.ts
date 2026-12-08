// A project as a graph (src/engine/drivers/repos/graph.ts): the repository,
// its worktrees (the main checkout one of them) with their dependencies by
// tool and build artifacts, its branches with their pull request and where
// they are on their remote. Every layer has its own action at its node: due
// ones as before, the others offered for the owner to start, never due, never
// ticked; what loses something for good is Destructive (a remote branch
// unless its pull request was merged at the head its remote has). A run never
// plans an offered action: the owner chooses it in a measurement.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { isDue, safetyOf } from "../src/engine/action.ts";
import { preselectOf } from "../src/engine/modes.ts";
import { plannedFrom } from "../src/plan/drivers.ts";
import { toolUsageOf } from "../src/domain/toolUsage.ts";
import { AbsolutePath, PrNumber } from "../src/domain/primitives.ts";
import { config } from "./support/world.ts";
import { deleteRemoteBranch } from "../src/engine/drivers/repos/actions.ts";
import { DriverId, OwnerKey } from "../src/engine/ids.ts";
import { lists, merged, repo, sha, surveyed, worktree } from "./support/repos.ts";

const withDependencies = async () => {
  const env = await merged();
  const feat = env.world.repos.get(worktree);
  if (feat !== undefined) feat.artifacts = [`${worktree}/node_modules`, `${worktree}/dist`];
  lists(env, { [worktree]: ["package.json", "pnpm-lock.yaml", "node_modules", "dist"] });
  env.world.branches.get(repo)?.set("spike", "c".repeat(40));
  env.world.tools.otherPulls.set(repo, [
    {
      number: PrNumber.make(7),
      url: "https://github.test/app/pull/7",
      branch: "spike",
      state: "Open",
    },
  ]);
  return env;
};

const at = (found: Awaited<ReturnType<typeof surveyed>>, kind: string, node: string) =>
  found.proposals.find((one) => one.kind === kind && one.node?.id === node);

describe("a branch with no upstream that origin's default branch already has", () => {
  test("is not 'commits only here': deleting it is Safe, already in origin/main", async () => {
    const env = await withDependencies();
    const old = "d".repeat(40);
    env.world.branches.get(repo)?.set("old", old);
    // main on origin was built on old's tip.
    const originMain = env.world.remoteBranches.get(repo)?.get("main") ?? assert.fail("main");
    env.world.ancestors.set(originMain, new Set([old]));
    const found = await surveyed(env);
    const deletion = at(found, "DeleteLocalBranch", "branch:old");
    assert.ok(deletion !== undefined && !isDue(deletion));
    assert.equal(deletion.regenerates, "Redownloaded");
    assert.equal(safetyOf(deletion), "Safe");
    assert.match(deletion.why, /old: already in origin\/main/);
    const node = found.graphs[0]?.nodes.find((one) => one.id === "branch:old");
    assert.equal(node?.facts._tag === "Branch" && node.facts.pushed, true);
    // spike's tip is nowhere on origin: still lost if deleted.
    const spike = at(found, "DeleteLocalBranch", "branch:spike");
    assert.ok(spike !== undefined && safetyOf(spike) === "Destructive");
    assert.match(spike.why, /commits only here/);
    await env.dispose();
  });
});

describe("deleting a branch on its remote", () => {
  const owner = { driver: DriverId.make("repos"), key: OwnerKey.make(repo), label: "app" };
  const spike = { remote: "origin", branch: "spike", head: sha("c") };
  const url = "https://github.test/app/pull/7";

  test("is Destructive unless its pull request was merged at that head", () => {
    const main = AbsolutePath.make(repo);
    const offered = deleteRemoteBranch(owner, main, { ...spike, pr: null }, false);
    assert.equal(safetyOf(offered), "Destructive");
    const open = { number: PrNumber.make(7), url, state: "Open" as const };
    assert.equal(
      safetyOf(deleteRemoteBranch(owner, main, { ...spike, pr: open }, false)),
      "Destructive",
    );
    const done = { number: PrNumber.make(7), url, state: "Merged" as const };
    assert.equal(safetyOf(deleteRemoteBranch(owner, main, { ...spike, pr: done })), "Safe");
  });
});

describe("a project's graph", () => {
  test("repo → worktrees → dependencies by tool and build artifacts; repo → branches → remote", async () => {
    const env = await withDependencies();
    const found = await surveyed(env);
    const nodes = found.graphs[0]?.nodes ?? [];
    const parentOf = new Map<string, string | null>(
      nodes.map((one) => [one.id, one.parent?._tag === "Node" ? one.parent.id : null]),
    );
    assert.equal(parentOf.get("repo"), null);
    assert.equal(parentOf.get(`worktree:${repo}`), "repo");
    assert.equal(parentOf.get(`worktree:${worktree}`), "repo");
    assert.equal(parentOf.get(`dependencies:${worktree}#pnpm`), `worktree:${worktree}`);
    assert.equal(parentOf.get(`artifacts:${worktree}`), `worktree:${worktree}`);
    assert.equal(parentOf.get("branch:feat"), "repo");
    assert.equal(parentOf.get("remote:origin/feat"), "branch:feat");
    const facts = new Map<string, (typeof nodes)[number]["facts"]>(
      nodes.map((one) => [one.id, one.facts]),
    );
    assert.deepEqual(facts.get(`worktree:${worktree}`), {
      _tag: "Worktree",
      path: worktree,
      main: false,
      branch: "feat",
      dirty: 0,
    });
    const branch = facts.get("branch:spike");
    assert.equal(branch?._tag === "Branch" && branch.pr?.state, "Open");
    const feat = facts.get("branch:feat");
    assert.equal(feat?._tag === "Branch" && feat.pr?.state, "Merged");
    // Every claim of the project names a node of its graph.
    const ids = new Set(nodes.map((one) => one.id as string));
    const claims = [...found.map.claims.values()].filter((claim) => claim.owner.driver === "repos");
    assert.ok(claims.every((claim) => claim.node !== undefined && ids.has(claim.node)));
    await env.dispose();
  });

  test("each layer its own action: dependencies, artifacts, the worktree, each branch, here and there", async () => {
    const env = await withDependencies();
    const found = await surveyed(env);
    const deps = at(found, "RemoveDependencies", `dependencies:${worktree}#pnpm`);
    const build = at(found, "RemoveArtifacts", `artifacts:${worktree}`);
    assert.equal(deps?.regenerates, "Redownloaded");
    assert.equal(build?.regenerates, "Rebuilt");
    // The repository is in use: offered, never due, never ticked, but Safe.
    for (const one of [deps, build]) {
      assert.ok(one !== undefined && !isDue(one) && !preselectOf(one));
      assert.equal(safetyOf(one), "Safe");
    }
    assert.equal(at(found, "RemoveWorktree", `worktree:${worktree}`)?.node?.whole, true);
    // The merged branch's deletion is due; spike's (only here) is offered and Destructive.
    const feat = at(found, "DeleteLocalBranch", "branch:feat");
    assert.ok(feat !== undefined && isDue(feat) && safetyOf(feat) === "Safe");
    const spike = at(found, "DeleteLocalBranch", "branch:spike");
    assert.ok(spike !== undefined && !isDue(spike));
    assert.equal(safetyOf(spike), "Destructive");
    // feat's pull request was merged at the head its remote has: deleting it
    // there is due and Safe (its content is in the default branch; the code
    // host can restore it), still never ticked in advance.
    const remote = at(found, "DeleteRemoteBranch", "remote:origin/feat");
    assert.ok(remote !== undefined && isDue(remote) && !preselectOf(remote));
    assert.equal(safetyOf(remote), "Safe");
    assert.deepEqual((remote.facts as { pr: unknown }).pr, {
      number: 42,
      url: "https://github.test/app/pull/42",
      state: "Merged",
    });
    // Nobody offers to delete a default branch, nor main's checked-out one.
    assert.equal(at(found, "DeleteLocalBranch", "branch:main"), undefined);
    assert.equal(at(found, "DeleteRemoteBranch", "remote:origin/main"), undefined);
    await env.dispose();
  });

  test("a run plans only what is due; what is offered is chosen in a measurement", async () => {
    const env = await withDependencies();
    const found = await surveyed(env);
    const daily = plannedFrom(found, config, []);
    const offered = found.proposals.filter((proposal) => proposal.kind === "RemoveDependencies");
    assert.ok(offered.length > 0 && offered.every((proposal) => !isDue(proposal)));
    assert.ok(!daily.steps.some((step) => step.spec.kind === "RemoveDependencies"));
    await env.dispose();
  });
});

test("tool usage: repositories using a tool, and how many of them idly", () => {
  assert.deepEqual(
    toolUsageOf([
      { owner: "/a", tool: "pnpm", idle: true },
      { owner: "/a", tool: "pnpm", idle: false },
      { owner: "/b", tool: "pnpm", idle: true },
      { owner: "/c", tool: "uv", idle: true },
    ]),
    [
      { tool: "pnpm", repos: 2, idle: 1 },
      { tool: "uv", repos: 1, idle: 1 },
    ],
  );
});
