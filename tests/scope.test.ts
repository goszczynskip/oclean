// Run scopes: a run looks at everything, one project or one worktree, and a
// new run supersedes only the open run of its own scope.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Exit, Option } from "effect";
import { scopeOf } from "../src/cli/shared.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { ALL, type RunScope, scopeCovers } from "../src/domain/records.ts";
import type { Step } from "../src/domain/step.ts";
import { applyNew, type Report } from "../src/workflows/apply.ts";
import { continueRun, type Decisions } from "../src/workflows/consent.ts";
import { viewRun } from "../src/workflows/views.ts";
import { makeWorld, START, WORKSPACE } from "./support/world.ts";

const quiet: Report = { _tag: "Quiet" };
const old = AbsolutePath.make(`${WORKSPACE}/old`);
const other = AbsolutePath.make(`${WORKSPACE}/other`);
const project = (path: AbsolutePath): RunScope => ({ _tag: "Project", path });

const approveAll = (steps: ReadonlyArray<Step>): Decisions => ({
  decide: steps.flatMap((step) =>
    step.state._tag === "Proposed" ? [{ no: step.no, decision: "Trash" as const }] : [],
  ),
  undecide: [],
  discardChanges: false,
  hold: false,
});

describe("run scope", () => {
  test("a project's run leaves the open run over everything open", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    env.world.add(other, 120, START);
    const everything = await env.run(applyNew(ALL, quiet));
    const limited = await env.run(applyNew(project(old), quiet));
    assert.deepEqual(limited.run.scope, project(old));
    assert.ok(limited.steps.every((step) => step.subject === old));
    assert.equal((await env.run(viewRun(everything.run.id))).status, "AwaitingConsent");
    assert.equal((await env.run(viewRun(limited.run.id))).status, "AwaitingConsent");
    // The older run of another scope can still be continued.
    const continued = await env.run(continueRun(everything.run.id, approveAll(everything.steps)));
    assert.ok(continued.steps.some((step) => step.state._tag === "Done"));
    await env.dispose();
  });

  test("a new run supersedes the open run of the same scope only", async () => {
    const env = await makeWorld();
    env.world.add(old, 120, START);
    const first = await env.run(applyNew(project(old), quiet));
    const everything = await env.run(applyNew(ALL, quiet));
    const second = await env.run(applyNew(project(old), quiet));
    assert.equal((await env.run(viewRun(first.run.id))).status, "Superseded");
    assert.equal((await env.run(viewRun(everything.run.id))).status, "AwaitingConsent");
    const refused = await env.run(Effect.exit(continueRun(first.run.id, approveAll(first.steps))));
    assert.ok(Exit.isFailure(refused));
    assert.match(String(refused.cause), new RegExp(`superseded by r${second.run.id}`));
    await env.dispose();
  });

  test("a worktree scope covers only that worktree", () => {
    const scope: RunScope = { _tag: "Worktree", path: old };
    assert.ok(scopeCovers(scope, old));
    assert.ok(scopeCovers(scope, AbsolutePath.make(`${old}/node_modules`)));
    assert.ok(!scopeCovers(scope, AbsolutePath.make(`${old}-2`)));
    assert.ok(scopeCovers(ALL, other));
  });

  test("the command line gives one scope at most", async () => {
    const none = { path: Option.none(), project: Option.none(), worktree: Option.none() };
    assert.deepEqual(await Effect.runPromise(scopeOf(none)), ALL);
    assert.deepEqual(await Effect.runPromise(scopeOf({ ...none, worktree: Option.some(old) })), {
      _tag: "Worktree",
      path: old,
    });
    assert.deepEqual(
      await Effect.runPromise(scopeOf({ ...none, path: Option.some(old) })),
      project(old),
    );
    const both = await Effect.runPromiseExit(
      scopeOf({ ...none, project: Option.some(old), worktree: Option.some(old) }),
    );
    assert.ok(Exit.isFailure(both));
  });
});
