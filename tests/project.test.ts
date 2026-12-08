// Projects: a run over a project or a worktree plans only what belongs to it,
// wherever its worktrees are; a project's view splits its bytes, counts what a
// run would free once, and is a dry run that writes nothing.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Exit, Option, Schema } from "effect";
import { AbsolutePath, EpochSeconds } from "../src/domain/primitives.ts";
import type { RunScope } from "../src/domain/records.ts";
import { Store } from "../src/store/Store.ts";
import { applyNew, type Report } from "../src/workflows/apply.ts";
import { continueRun } from "../src/workflows/consent.ts";
import { measure } from "../src/workflows/measure.ts";
import { projectDetail } from "../src/workflows/project.ts";
import { scan } from "../src/workflows/scan.ts";
import { viewRun } from "../src/workflows/views.ts";
import { ProjectJson } from "../src/contract/run.ts";
import { fakeDriver } from "./support/drivers.ts";
import { measured } from "./support/constants.ts";
import { kindOf, makeWorld, START, WORKSPACE } from "./support/world.ts";
import { deciding } from "./support/decisions.ts";
import { overTheWire } from "./support/wire.ts";

const quiet: Report = { _tag: "Quiet" };
const at = (path: string) => AbsolutePath.make(path);
const app = at(`${WORKSPACE}/app`);
const app2 = at(`${WORKSPACE}/app2`);
// A worktree of app kept outside its folder, as `git worktree add ../wt/feat` does.
const feat = at(`${WORKSPACE}/wt/app-feat`);
const project = (path: AbsolutePath): RunScope => ({ _tag: "Project", path });
const worktree = (path: AbsolutePath): RunScope => ({ _tag: "Worktree", path });

// Where a step acts: its repository or worktree (build products by their root).
const whereOf = (step: { readonly subject: string; readonly spec: { readonly _tag: string } }) => {
  const facts = "facts" in step.spec ? step.spec.facts : null;
  const root =
    typeof facts === "object" && facts !== null && "root" in facts ? facts.root : undefined;
  return typeof root === "string" ? root : step.subject;
};

const subjects = (
  steps: ReadonlyArray<{ readonly subject: string; readonly spec: { readonly _tag: string } }>,
) => [...new Set(steps.map((step) => whereOf(step)))].toSorted();

// app idle for long with an idle worktree elsewhere; app2, its sibling by
// name, idle too.
const twoProjects = async () => {
  const env = await makeWorld();
  env.world.add(app, 120, START, { artifacts: [`${app}/node_modules`] });
  env.world.add(feat, 45, START, {
    main: app,
    branch: "feat",
    bytes: 4_000,
    artifacts: [`${feat}/node_modules`],
  });
  env.world.add(app2, 120, START, { artifacts: [`${app2}/node_modules`] });
  return env;
};

describe("project scope", () => {
  test("a project is its repository and its worktrees elsewhere, not its sibling by name", async () => {
    const env = await twoProjects();
    const view = await env.run(scan(project(app)));
    assert.deepEqual(subjects(view.planned), [app, feat]);
    assert.ok(view.planned.some((step) => kindOf(step) === "RemoveWorktree"));
    const other = await env.run(scan(project(app2)));
    assert.deepEqual(subjects(other.planned), [app2]);
    await env.dispose();
  });

  test("a project named by one of its worktrees is the whole project", async () => {
    const env = await twoProjects();
    const view = await env.run(projectDetail(feat));
    assert.equal(view.path, app);
    assert.deepEqual(subjects(view.steps), [app, feat]);
    await env.dispose();
  });

  test("a worktree scope plans that worktree only", async () => {
    const env = await twoProjects();
    const view = await env.run(scan(worktree(feat)));
    assert.deepEqual(subjects(view.planned), [feat]);
    assert.deepEqual(view.planned.map((step) => kindOf(step)).toSorted(), [
      "RemoveDependencies",
      "RemoveWorktree",
    ]);
    await env.dispose();
  });

  test("other drivers' steps are not a project's: they look at the whole machine", async () => {
    const env = await twoProjects();
    const cache = at("/Users/test/Library/Caches/tool");
    env.world.file = { ...env.world.file, sources: { caches: true } };
    env.world.engine.drivers = [
      ...env.world.engine.drivers,
      fakeDriver("devToolData", [{ path: cache, key: "tool" }]),
    ];
    env.world.engine.sizes.set(cache, measured(500));
    const scoped = await env.run(scan(project(app)));
    assert.ok(!subjects(scoped.planned).includes(cache));
    const all = await env.run(scan({ _tag: "All" }));
    assert.ok(subjects(all.planned).includes(cache));
    await env.dispose();
  });
});

describe("scoped runs", () => {
  test("worktree and project runs supersede only runs of their own scope", async () => {
    const env = await twoProjects();
    const ofWorktree = await env.run(applyNew(worktree(feat), quiet));
    const ofProject = await env.run(applyNew(project(app), quiet));
    const ofSibling = await env.run(applyNew(project(app2), quiet));
    for (const run of [ofWorktree, ofProject, ofSibling]) {
      assert.equal((await env.run(viewRun(run.run.id))).status, "AwaitingConsent");
    }
    const again = await env.run(applyNew(worktree(feat), quiet));
    assert.equal((await env.run(viewRun(ofWorktree.run.id))).status, "Superseded");
    const refused = await env.run(
      Effect.exit(continueRun(ofWorktree.run.id, deciding([], "Trash"))),
    );
    assert.ok(Exit.isFailure(refused));
    // Consent in the worktree's run removes the worktree and nothing else.
    const done = await env.run(
      continueRun(
        again.run.id,
        deciding(
          again.steps.filter((step) => step.state._tag === "Proposed"),
          "Trash",
        ),
      ),
    );
    assert.deepEqual(subjects(done.steps), [feat]);
    assert.ok(!env.world.repos.has(feat));
    assert.ok(env.world.repos.has(app) && env.world.repos.has(app2));
    assert.deepEqual(env.world.trash, []);
    await env.dispose();
  });

  test("a scope is stored by its canonical key, so other names of it supersede", async () => {
    const env = await twoProjects();
    // A project named by its worktree or a folder inside it is the main repository.
    const byWorktree = await env.run(applyNew(project(at(`${feat}/src`)), quiet));
    assert.deepEqual(byWorktree.run.scope, project(app));
    const byFolder = await env.run(applyNew(project(at(`${app}/packages/web`)), quiet));
    assert.deepEqual(byFolder.run.scope, project(app));
    assert.equal((await env.run(viewRun(byWorktree.run.id))).status, "Superseded");
    // A worktree named by a folder inside it is its root.
    const inside = await env.run(applyNew(worktree(at(`${feat}/src`)), quiet));
    assert.deepEqual(inside.run.scope, worktree(feat));
    assert.deepEqual(subjects(inside.steps), [feat]);
    // A folder of repositories is no repository: it stays as given.
    const folder = await env.run(applyNew(project(at(WORKSPACE)), quiet));
    assert.deepEqual(folder.run.scope, project(at(WORKSPACE)));
    await env.dispose();
  });

  test("a run stored before scopes were canonical keeps its path", async () => {
    const env = await twoProjects();
    const old = await env.run(
      Effect.gen(function* () {
        const store = yield* Store;
        const revision = yield* store.syncConfigRevision(env.world.file, EpochSeconds.make(START));
        return yield* store.createRun({
          createdAt: EpochSeconds.make(START),
          scope: project(at(`${app}/src`)),
          session: null,
          configRevisionId: revision.id,
          steps: [],
        });
      }),
    );
    await env.run(applyNew(project(app), quiet));
    assert.deepEqual((await env.run(viewRun(old))).run.scope, project(at(`${app}/src`)));
    await env.dispose();
  });
});

describe("project view", () => {
  test("bytes split by where they are; a worktree removed whole frees its artifacts once", async () => {
    const env = await makeWorld();
    env.world.add(app, 1, START, { bytes: 10_000 });
    env.world.add(feat, 45, START, {
      main: app,
      branch: "feat",
      bytes: 4_000,
      artifacts: [`${feat}/node_modules`],
    });
    const view = await env.run(projectDetail(app));
    assert.deepEqual(view.size, {
      git: 0,
      workingTree: 10_000,
      worktrees: 3_000,
      artifacts: 1_000,
      archive: 0,
      total: 14_000,
    });
    assert.deepEqual(view.worktrees, [{ path: feat, branch: "feat", bytes: 3_000 }]);
    // RemoveWorktree frees the 4 000 bytes, node_modules included.
    assert.equal(view.reclaimableBytes, 4_000);
    assert.deepEqual(
      view.steps.map((step) => [kindOf(step), step.frees]),
      [
        ["RemoveWorktree", 4_000],
        ["RemoveDependencies", 0],
      ],
    );
    assert.equal(view.lastActivity, START - 86_400);
    // The measurement frees as much: the project is one owner of the repos driver.
    const measurement = await env.run(measure);
    const of = (name: string) => measurement.categories.find((entry) => entry.category === name);
    assert.equal(of("Repos")?.reclaimableBytes, 4_000);
    assert.deepEqual(
      measurement.projects.map((one) => one.path),
      [app],
    );
    await env.dispose();
  });

  test("a measurement counts a removed worktree's artifacts once, beside other worktrees", async () => {
    const env = await makeWorld();
    env.world.add(app, 1, START, { bytes: 10_000 });
    env.world.add(feat, 45, START, {
      main: app,
      branch: "feat",
      bytes: 4_000,
      artifacts: [`${feat}/node_modules`],
    });
    env.world.add(`${WORKSPACE}/wt/app-busy`, 1, START, {
      main: app,
      branch: "busy",
      bytes: 4_000,
    });
    const measurement = await env.run(measure);
    const of = (name: string) => measurement.categories.find((entry) => entry.category === name);
    assert.equal(of("Repos")?.reclaimableBytes, 4_000);
    assert.equal(measurement.reclaimableBytes, 4_000);
    assert.equal((await env.run(projectDetail(app))).reclaimableBytes, 4_000);
    await env.dispose();
  });

  test("a dry run: no run, no measurement, no config revision, nothing moved", async () => {
    const env = await twoProjects();
    const view = await env.run(projectDetail(app));
    assert.ok(view.steps.some((step) => step.consent));
    const written = await env.run(
      Effect.gen(function* () {
        const store = yield* Store;
        return {
          run: Option.isSome(yield* store.latestRunId),
          measurement: (yield* store.latestMeasurement) !== null,
          revision: (yield* store.latestConfigRevision) !== null,
        };
      }),
    );
    assert.deepEqual(written, { run: false, measurement: false, revision: false });
    assert.deepEqual(env.world.trash, []);
    assert.deepEqual(env.world.repos.get(app)?.artifacts, [`${app}/node_modules`]);
    await env.dispose();
  });

  test("holds on the project, its worktrees and its branches are shown; others are not", async () => {
    const env = await twoProjects();
    const now = EpochSeconds.make(START);
    await env.run(
      Effect.gen(function* () {
        const store = yield* Store;
        yield* store.addRepoHold(feat, "Cli", now, null);
        yield* store.addRepoHold(app2, "Cli", now, null);
        const held = {
          kind: "Branch",
          label: null,
          origin: "Gui",
          at: now,
          until: null,
        } as const;
        yield* store.addKeyedHold({ ...held, key: `${app}#feat` });
        yield* store.addKeyedHold({ ...held, key: `${app2}#feat` });
      }),
    );
    const view = await env.run(projectDetail(app));
    assert.deepEqual(
      view.holds.map((hold) => (hold._tag === "Keyed" ? `Keyed ${hold.key}` : hold.path)),
      [feat, `Keyed ${app}#feat`].toSorted(),
    );
    // A kept worktree is not proposed.
    assert.ok(!view.steps.some((step) => kindOf(step) === "RemoveWorktree"));
    await env.dispose();
  });

  test("a path in no repository is refused", async () => {
    const env = await twoProjects();
    const exit = await env.run(Effect.exit(projectDetail(at(`${WORKSPACE}/nowhere`))));
    assert.ok(Exit.isFailure(exit));
    assert.match(String(exit.cause), /in no repository/);
    await env.dispose();
  });

  test("the plugin decodes the project as the CLI prints it", async () => {
    const env = await twoProjects();
    const view = await env.run(projectDetail(app));
    await env.dispose();
    const shown = Schema.decodeUnknownSync(ProjectJson)(overTheWire(view));
    assert.equal(shown.name, "app");
    assert.deepEqual(
      shown.steps.map((step) => step.spec.kind),
      view.steps.map((step) => kindOf(step)),
    );
    assert.equal(
      shown.steps.reduce((total, step) => total + step.frees, 0),
      shown.reclaimableBytes,
    );
  });
});
