// Cleaning up a session after its pull request was merged, through the
// plugin's server part and the CLI's `pr`: the preview, then a click that
// approves exactly what the preview showed, refused when the plan changed
// meanwhile. The CLI is the real workflows in a test world, its output
// crossing as JSON, as it does between processes.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { mergedPrJson, prCleanedJson } from "../src/cli/json.ts";
import { AbsolutePath, CommitSha, EpochSeconds, PrNumber } from "../src/domain/primitives.ts";
import { cleanMergedPr, mergedPr } from "../src/workflows/mergedPr.ts";
import { latestRun } from "../src/workflows/views.ts";
import { cleanSession, type PrPorts, prStatus } from "../plugin/src/server/prClean.ts";
import { makeJobs } from "../plugin/src/server/jobs.ts";
import { makePrStatusCache } from "../plugin/src/server/prStatusCache.ts";
import { makeWorld, START, WORKSPACE } from "./support/world.ts";
import { overTheWire } from "./support/wire.ts";

const repo = `${WORKSPACE}/app`;
const worktree = `${WORKSPACE}/app-feat`;
const MAIN = "a".repeat(40);
const HEAD = "b".repeat(40);
const SESSION = "ses_worktree";

const merged = async () => {
  const env = await makeWorld();
  const { world } = env;
  world.tools.pullRequests = { _tag: "Available", version: "2.62.0" };
  world.add(repo, 1, START, { head: MAIN, branch: "main" });
  world.add(worktree, 1, START, { main: repo, branch: "feat", head: HEAD });
  world.branches.set(
    repo,
    new Map([
      ["main", MAIN],
      ["feat", HEAD],
    ]),
  );
  world.remoteBranches.set(
    repo,
    new Map([
      ["main", MAIN],
      ["feat", HEAD],
    ]),
  );
  world.defaultBranches.set(repo, ["main"]);
  world.tools.mergedPulls.set(repo, [
    {
      number: PrNumber.make(42),
      url: "https://github.test/app/pull/42",
      branch: "feat",
      headRefOid: CommitSha.make(HEAD),
      mergedAt: EpochSeconds.make(START - 3600),
      baseRefName: "main",
    },
  ]);
  return env;
};

type Env = Awaited<ReturnType<typeof merged>>;

// The CLI's `pr <worktree> [--clean <fingerprint>]` on the test world.
const cliOf = (env: Env, calls: Array<string>) => async (args: ReadonlyArray<string>) => {
  calls.push(args.join(" "));
  const directory = AbsolutePath.make(args[1] ?? "/");
  const fingerprint = args[2] === "--clean" ? args[3] : undefined;
  return fingerprint === undefined
    ? mergedPrJson(await env.run(mergedPr(directory)))
    : prCleanedJson(await env.run(cleanMergedPr(directory, fingerprint)));
};

const portsOf = (env: Env) => {
  const calls: Array<string> = [];
  const desktop: Array<string> = [];
  const cli = cliOf(env, calls);
  const ports: PrPorts = {
    cli: (args) => Effect.promise(() => cli(args)).pipe(Effect.map(overTheWire)),
    session: () => Effect.succeed({ directory: worktree, projectID: "prj_app" }),
    refreshWorktrees: (projectID) => Effect.sync(() => void desktop.push(`refresh ${projectID}`)),
    moveSession: (session, directory) =>
      Effect.sync(() => void desktop.push(`move ${session} ${directory}`)),
  };
  return { ports, calls, desktop };
};

// The run the click made, as the store has it now.
const latestSteps = async (env: Env) => (await env.run(latestRun))?.steps ?? [];

describe("cleaning a session after its pull request was merged", () => {
  test("approves exactly the previewed steps, then refreshes Desktop and moves the session", async () => {
    const env = await merged();
    const { ports, calls, desktop } = portsOf(env);
    const preview = await Effect.runPromise(prStatus(ports, SESSION));
    assert.ok(preview !== null);
    assert.equal(preview.pr.number, 42);
    assert.deepEqual(
      preview.steps.map((step) => step.kind),
      ["RemoveWorktree", "DeleteLocalBranch", "DeleteRemoteBranch"],
    );
    const result = await Effect.runPromise(cleanSession(ports, SESSION, preview.fingerprint));
    assert.equal(result.outcome, "Cleaned");
    assert.equal(result.movedTo, repo);
    assert.ok(result.steps.every((step) => step.state === "Done"));
    assert.equal(env.world.repos.has(worktree), false);
    assert.deepEqual(env.world.branchLog, ["local feat", "origin feat"]);
    // One removal, by the CLI; Desktop only refreshes its list, then the session moves.
    assert.deepEqual(desktop, ["refresh prj_app", `move ${SESSION} ${repo}`]);
    // Exactly the previewed steps were decided for the Trash. The pull request
    // was merged at the remote branch's head: deleting it there is Safe (the
    // code host can restore it), so nothing needed confirming.
    const steps = await latestSteps(env);
    assert.equal(steps.filter((step) => step.state._tag === "Done").length, 3);
    assert.deepEqual(calls, [`pr ${worktree}`, `pr ${worktree} --clean ${preview.fingerprint}`]);
    await env.dispose();
  });

  test("refuses a plan that changed since the preview, and returns the new one", async () => {
    const env = await merged();
    const { ports, desktop } = portsOf(env);
    const preview = await Effect.runPromise(prStatus(ports, SESSION));
    assert.ok(preview !== null);
    // Someone pushed to the remote branch: it is no longer deleted.
    env.world.remoteBranches.get(repo)?.set("feat", "e".repeat(40));
    const result = await Effect.runPromise(cleanSession(ports, SESSION, preview.fingerprint));
    assert.equal(result.outcome, "Changed");
    assert.deepEqual(
      result.preview?.steps.map((step) => step.kind),
      ["RemoveWorktree", "DeleteLocalBranch"],
    );
    assert.notEqual(result.preview?.fingerprint, preview.fingerprint);
    assert.ok(env.world.repos.has(worktree));
    assert.deepEqual(env.world.branchLog, []);
    assert.deepEqual(desktop, []);
    // The run made for the click is closed without a decision.
    const steps = await latestSteps(env);
    assert.ok(steps.length > 0);
    assert.ok(steps.every((step) => step.state._tag === "Withdrawn"));
    await env.dispose();
  });

  test("a step that does not pass its checks leaves the session where it is", async () => {
    const env = await merged();
    const { ports, desktop } = portsOf(env);
    const preview = await Effect.runPromise(prStatus(ports, SESSION));
    // Between the click's plan and its consent (the lock taken again), the
    // worktree gets a change.
    const before = env.world.locksTaken;
    env.world.onLock = (taken) => {
      const found = env.world.repos.get(worktree);
      if (taken === before + 2 && found !== undefined) found.dirty = true;
    };
    assert.ok(preview !== null);
    const result = await Effect.runPromise(cleanSession(ports, SESSION, preview.fingerprint));
    assert.equal(result.outcome, "Incomplete");
    assert.equal(result.movedTo, null);
    assert.equal(result.steps[0]?.reason, "it has uncommitted or untracked files");
    assert.ok(env.world.repos.has(worktree));
    assert.deepEqual(desktop, []);
    await env.dispose();
  });

  test("a session whose worktree's pull request is not merged has nothing to clean", async () => {
    const env = await merged();
    env.world.tools.mergedPulls.clear();
    const { ports } = portsOf(env);
    assert.equal(await Effect.runPromise(prStatus(ports, SESSION)), null);
    await env.dispose();
  });
});

const inScope =
  (scope: Scope.Scope) =>
  <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.forkIn(effect, scope);

const scans = (calls: ReadonlyArray<string>) =>
  calls.filter((call) => call.startsWith("pr ") && !call.includes("--clean")).length;

describe("the header's pull request status", () => {
  test("is kept per directory for 30 seconds, and forgotten after a clean", async () => {
    const env = await merged();
    const { ports, calls } = portsOf(env);
    const program = Effect.gen(function* () {
      const cache = makePrStatusCache(makeJobs(inScope(yield* Effect.scope)));
      const first = yield* cache.status(ports, SESSION);
      yield* cache.status(ports, SESSION);
      yield* TestClock.adjust("29 seconds");
      yield* cache.status(ports, SESSION);
      const within = scans(calls);
      yield* TestClock.adjust("2 seconds");
      yield* cache.status(ports, SESSION);
      const after = scans(calls);
      // A clean makes the next answer fresh: the worktree is gone.
      yield* cache.clean(ports, SESSION, first?.fingerprint ?? "");
      const cleaned = yield* cache.status(ports, SESSION);
      return { within, after, cleaned, total: scans(calls) };
    });
    const found = await Effect.runPromise(
      Effect.provide(Effect.scoped(program), TestClock.layer()),
    );
    assert.deepEqual([found.within, found.after], [1, 2]);
    assert.equal(found.cleaned, null);
    assert.equal(found.total, 3);
    await env.dispose();
  });
});
