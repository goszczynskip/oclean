// A new run supersedes the older runs of its own scope: their waiting steps
// are invalidated before it acts, so an approval given on an older plan never
// executes, and runs of other scopes stay open.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Exit, Schema } from "effect";
import { AbsolutePath, EpochSeconds, type RunId, SessionId } from "../src/domain/primitives.ts";
import { Store } from "../src/store/Store.ts";
import { ALL, type RunScope } from "../src/domain/records.ts";
import type { Step } from "../src/domain/step.ts";
import { applyNew, type Report } from "../src/workflows/apply.ts";
import { continueRun } from "../src/workflows/consent.ts";
import { status } from "../src/workflows/status.ts";
import { viewRun } from "../src/workflows/views.ts";
import { runJson } from "../src/cli/json.ts";
import { runViewOf } from "../plugin/src/views.ts";
import { RunJson } from "../src/contract/run.ts";
import { decidedLine, failedSteps, supersededLine } from "../plugin/src/gui/reviewModel.ts";
import { makeWorld, START, WORKSPACE } from "./support/world.ts";
import { deciding } from "./support/decisions.ts";
import { overTheWire } from "./support/wire.ts";

const quiet: Report = { _tag: "Quiet" };
const at = (path: string) => AbsolutePath.make(path);
const app = at(`${WORKSPACE}/app`);
const app2 = at(`${WORKSPACE}/app2`);
const feat = at(`${WORKSPACE}/wt/app-feat`);
const project = (path: AbsolutePath): RunScope => ({ _tag: "Project", path });
const worktree = (path: AbsolutePath): RunScope => ({ _tag: "Worktree", path });

const world = async () => {
  const env = await makeWorld();
  env.world.add(app, 120, START, { artifacts: [`${app}/node_modules`] });
  env.world.add(feat, 45, START, { main: app, branch: "feat", bytes: 4_000 });
  env.world.add(app2, 120, START, { artifacts: [`${app2}/node_modules`] });
  return env;
};

type Env = Awaited<ReturnType<typeof world>>;

const waiting = (steps: ReadonlyArray<Step>) =>
  steps.filter((step) => step.state._tag === "Proposed" || step.state._tag === "Approved");

const reasons = (steps: ReadonlyArray<Step>) =>
  steps.flatMap((step) => (step.state._tag === "Invalidated" ? [step.state.reason] : []));

// The run as it is now: its status, what still waits, and why steps left it.
const now = async (env: Env, id: RunId) => {
  const view = await env.run(viewRun(id));
  return { status: view.status, waiting: waiting(view.steps).length, reasons: reasons(view.steps) };
};

describe("superseding", () => {
  test("an All run supersedes the older All run", async () => {
    const env = await world();
    const daily = await env.run(applyNew(ALL, quiet));
    assert.ok(waiting(daily.steps).length > 0);
    const asked = await env.run(applyNew(ALL, quiet));
    const old = await now(env, daily.run.id);
    assert.equal(old.status, "Superseded");
    assert.equal(old.waiting, 0);
    assert.deepEqual(
      new Set(old.reasons),
      new Set([`superseded by r${asked.run.id}`]),
      "every waiting step left as superseded",
    );
    assert.equal(old.reasons.length, waiting(daily.steps).length);
    // And the next run supersedes it in turn.
    const next = await env.run(applyNew(ALL, quiet));
    assert.equal((await now(env, asked.run.id)).status, "Superseded");
    assert.equal((await now(env, asked.run.id)).waiting, 0);
    assert.equal((await now(env, next.run.id)).status, "AwaitingConsent");
    await env.dispose();
  });

  test("an approval given on an older plan never executes", async () => {
    const env = await world();
    const first = await env.run(applyNew(ALL, quiet));
    // Decided, not acted on yet.
    const held = await env.run(
      continueRun(first.run.id, deciding(waiting(first.steps), "Trash", { hold: true })),
    );
    assert.ok(held.steps.some((step) => step.state._tag === "Approved"));
    const second = await env.run(applyNew(ALL, quiet));
    const old = await env.run(viewRun(first.run.id));
    assert.ok(old.steps.every((step) => step.state._tag !== "Approved"));
    // The newer run asks again: nothing comes over decided.
    assert.ok(second.steps.every((step) => step.state._tag !== "Approved"));
    const refused = await env.run(Effect.exit(continueRun(first.run.id, deciding([], "Trash"))));
    assert.ok(Exit.isFailure(refused));
    assert.deepEqual(env.world.trash, []);
    assert.ok(env.world.repos.has(app) && env.world.repos.has(app2));
    await env.dispose();
  });

  test("a step decided to be kept or put off, not acted on yet, is superseded with its decision", async () => {
    const env = await world();
    const first = await env.run(applyNew(ALL, quiet));
    const decided = waiting(first.steps).map((step, index) => ({
      no: step.no,
      decision: index % 2 === 0 ? ("Later" as const) : ("Keep30" as const),
    }));
    assert.ok(decided.length >= 2);
    await env.run(
      continueRun(first.run.id, {
        decide: decided,
        undecide: [],
        discardChanges: false,
        hold: true,
      }),
    );
    const second = await env.run(applyNew(ALL, quiet));
    const old = await env.run(viewRun(first.run.id));
    const left = old.steps.flatMap((step) =>
      step.state._tag === "Invalidated" ? [[step.no, step.state.approval?.decision]] : [],
    );
    assert.deepEqual(
      left,
      decided.map((entry) => [entry.no, entry.decision]),
    );
    assert.deepEqual(new Set(reasons(old.steps)), new Set([`superseded by r${second.run.id}`]));
    // Never carried out: nothing kept, nothing removed.
    assert.deepEqual(env.world.trash, []);
    const holds = await env.run(Store.use((store) => store.activeHolds(EpochSeconds.make(START))));
    assert.deepEqual(holds, []);
    await env.dispose();
  });

  test("a project run supersedes only runs of the same project", async () => {
    const env = await world();
    const everything = await env.run(applyNew(ALL, quiet));
    const ofApp = await env.run(applyNew(project(app), quiet));
    const ofApp2 = await env.run(applyNew(project(app2), quiet));
    const again = await env.run(applyNew(project(app), quiet));
    assert.equal((await now(env, ofApp.run.id)).status, "Superseded");
    assert.equal((await now(env, ofApp.run.id)).waiting, 0);
    for (const open of [everything, ofApp2, again]) {
      const view = await now(env, open.run.id);
      assert.equal(view.status, "AwaitingConsent");
      assert.deepEqual(view.reasons, []);
    }
    await env.dispose();
  });

  test("a worktree run supersedes only runs of the same worktree", async () => {
    const env = await world();
    const ofProject = await env.run(applyNew(project(app), quiet));
    const ofWorktree = await env.run(applyNew(worktree(feat), quiet));
    const again = await env.run(applyNew(worktree(feat), quiet));
    assert.equal((await now(env, ofWorktree.run.id)).status, "Superseded");
    assert.equal((await now(env, ofProject.run.id)).status, "AwaitingConsent");
    assert.ok((await now(env, ofProject.run.id)).waiting > 0);
    assert.equal((await now(env, again.run.id)).status, "AwaitingConsent");
    await env.dispose();
  });

  test("a scoped run never supersedes the All run, nor the All run a scoped one", async () => {
    const env = await world();
    const ofApp = await env.run(applyNew(project(app), quiet));
    const everything = await env.run(applyNew(ALL, quiet));
    assert.equal((await now(env, ofApp.run.id)).status, "AwaitingConsent");
    assert.deepEqual((await now(env, ofApp.run.id)).reasons, []);
    const ofFeat = await env.run(applyNew(worktree(feat), quiet));
    assert.equal((await now(env, everything.run.id)).status, "AwaitingConsent");
    assert.deepEqual((await now(env, everything.run.id)).reasons, []);
    assert.equal((await now(env, ofFeat.run.id)).status, "AwaitingConsent");
    await env.dispose();
  });

  test("the older run's session hears it, and status counts only the newest run", async () => {
    const env = await world();
    const session = SessionId.make("ses_old");
    const first = await env.run(applyNew(ALL, { _tag: "Session", session }));
    const second = await env.run(applyNew(ALL, quiet));
    const told = env.world.told.filter((entry) => entry.description === "Cleanup superseded");
    assert.equal(told.length, 1);
    assert.equal(told[0]?.session, session);
    assert.match(
      told[0]?.text ?? "",
      new RegExp(`r${first.run.id} was superseded by r${second.run.id}`),
    );
    const latest = (await env.run(status)).latest;
    assert.equal(latest?.ref, `r${second.run.id}`);
    assert.equal(latest?.awaiting, waiting(second.steps).length);
    await env.dispose();
  });

  test("the old run's review says it was superseded, in one line, with nothing to decide", async () => {
    const env = await world();
    const first = await env.run(applyNew(ALL, quiet));
    const count = waiting(first.steps).length;
    const second = await env.run(applyNew(ALL, quiet));
    const old = await env.run(viewRun(first.run.id));
    // As the CLI prints it and the GUI shows it.
    const view = runViewOf(Schema.decodeUnknownSync(RunJson)(overTheWire(runJson(old))));
    assert.equal(
      supersededLine(view),
      `Superseded by r${second.run.id}: ${count} waiting steps were not acted on; decide in the newer run.`,
    );
    assert.deepEqual(failedSteps(view), []);
    assert.doesNotMatch(decidedLine(view), /skipped/);
    await env.dispose();
  });
});
