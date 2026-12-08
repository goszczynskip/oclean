// The repos and archives drivers over the machine in memory: what each kind
// of repository gets is what the old planner planned (checked against it,
// scope by scope), every proposal passes the engine's refusal, and a project
// is one owner whose folders and build products add up to its bytes once.
import { isDue } from "../src/engine/action.ts";
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect } from "effect";
import { AbsolutePath, Bytes, EpochSeconds, Sha256Hex } from "../src/domain/primitives.ts";
import { ALL } from "../src/domain/records.ts";
import { archivesDriver } from "../src/engine/drivers/archives/driver.ts";
import { projectBreakdown, projectReclaim } from "../src/engine/drivers/repos/project.ts";
import { toStep } from "../src/engine/stepBridge.ts";
import { Store } from "../src/store/Store.ts";
import {
  fresh,
  inMachine,
  kinds,
  leftAlone,
  withheldRemovals,
  lists,
  ofKind,
  project,
  sameAsBefore,
  surveyed,
} from "./support/repos.ts";
import { DAY, START, WORKSPACE } from "./support/world.ts";
import { HOME } from "./support/constants.ts";

describe("repos driver: idle repositories, as the old planner", () => {
  test("a repository used recently gets nothing", async () => {
    const env = await fresh((world) => world.add(`${WORKSPACE}/fresh`, 3, START));
    assert.deepEqual(kinds(await sameAsBefore(env, "a repository used recently gets nothing")), []);
    await env.dispose();
  });

  test("idle past the artifact age: rebuildable directories go and git gc runs, at once", async () => {
    const env = await fresh((world) =>
      world.add(`${WORKSPACE}/web`, 40, START, { artifacts: [`${WORKSPACE}/web/node_modules`] }),
    );
    lists(env, { [`${WORKSPACE}/web`]: ["package.json", "node_modules"] });
    const found = await sameAsBefore(
      env,
      "idle past the artifact age: rebuildable directories go and git gc runs, at once",
    );
    assert.deepEqual(kinds(found), ["GitGc web", "RemoveArtifacts web"]);
    const tags = found.proposals.filter(isDue).map((one) => toStep(one)?.spec._tag);
    assert.deepEqual(tags, ["DriverChore", "DriverChore"]);
    const removal = found.proposals.find((one) => one.kind === "RemoveDependencies");
    assert.deepEqual(removal?.frees, { _tag: "Known", bytes: 1000 });
    // Mole's recency: changed this week, the build products stay.
    assert.ok(removal?.guards.some((guard) => guard._tag === "NotModifiedSince"));
    await env.dispose();
  });

  // A run of the Trash drops the removals of what is under it (engine/stops.ts
  // settledOf): it frees them too, so its figure has them (owner decision
  // 2026-12-05: a row's could free is the most any of its ways frees).
  test("the Trash frees a repository with its rebuildable folders; the archive leaves them out", async () => {
    const old = `${WORKSPACE}/old`;
    const env = await fresh((world) =>
      world.add(old, 120, START, { artifacts: [`${old}/node_modules`] }),
    );
    lists(env, { [old]: ["package.json", "node_modules"] });
    const found = await surveyed(env);
    const frees = (kind: string) => ofKind(found, kind).frees;
    assert.deepEqual(frees("RemoveDependencies"), { _tag: "Known", bytes: 1000 });
    assert.deepEqual(frees("TrashOriginal"), { _tag: "Known", bytes: 10_000 });
    assert.equal((ofKind(found, "Archive").facts as { bytes: number }).bytes, 9000);
    await env.dispose();
  });

  test("idle past the archive age: archived at once; the original waits for consent", async () => {
    const env = await fresh((world) => world.add(`${WORKSPACE}/old`, 120, START));
    const found = await sameAsBefore(
      env,
      "idle past the archive age: archived at once; the original waits for consent",
    );
    assert.deepEqual(kinds(found), ["Archive old", "GitGc old", "TrashOriginal old"]);
    const trash = found.proposals.find((one) => one.kind === "TrashOriginal");
    assert.equal(trash === undefined ? null : toStep(trash)?.spec._tag, "DriverAction");
    await env.dispose();
  });

  test("delete rules, repos.keep, nested repositories and archive roots", async () => {
    const env = await fresh((world) => {
      world.add(`${WORKSPACE}/tutorials/react`, 120, START);
      world.add(`${WORKSPACE}/test-thing`, 120, START);
      world.add(`${WORKSPACE}/precious`, 400, START);
      world.add(`${WORKSPACE}/outer`, 120, START);
      world.add(`${WORKSPACE}/outer/inner`, 2, START);
      world.add(`${HOME}/Documents/notes`, 400, START);
    });
    const found = await sameAsBefore(
      env,
      "delete rules, repos.keep, nested repositories and archive roots",
    );
    assert.deepEqual(kinds(found), [
      `GitGc ${HOME}/Documents/notes`,
      "GitGc outer",
      "GitGc precious",
      "GitGc test-thing",
      "GitGc tutorials/react",
      "TrashRepo test-thing",
      "TrashRepo tutorials/react",
    ]);
    // Their removals are withheld, each with why (owner decision 2026-12-05). The old planner
    // withheld outer for the repository inside it too; inner could go by itself, so outer is
    // offered with it, not due while inner is in use (owner report 2026-12-05, law N1).
    assert.deepEqual(
      withheldRemovals(found).map((one) => one.reason),
      ["outside the archive roots", "kept by repos.keep in config.json"],
    );
    const outer = found.proposals.find(
      (one) => one.kind === "TrashOriginal" && one.targets[0] === `${WORKSPACE}/outer`,
    );
    assert.equal(outer?.due, false);
    assert.match(outer?.why ?? "", /With the repositories inside it: inner\./);
    assert.deepEqual(leftAlone(found), []);
    await env.dispose();
  });

  test("a hold protects like repos.keep while it lasts", async () => {
    const env = await fresh((world) => world.add(`${WORKSPACE}/held`, 120, START));
    const repo = AbsolutePath.make(`${WORKSPACE}/held`);
    await env.run(
      Effect.gen(function* () {
        yield* (yield* Store).addRepoHold(
          repo,
          "Cli",
          EpochSeconds.make(START),
          EpochSeconds.make(START + 10),
        );
      }),
    );
    assert.deepEqual(
      kinds(await sameAsBefore(env, "a hold protects like repos.keep while it lasts")),
      ["GitGc held"],
    );
    await env.at(START + 20);
    assert.deepEqual(
      kinds(await sameAsBefore(env, "a hold protects like repos.keep while it lasts")),
      ["Archive held", "GitGc held", "TrashOriginal held"],
    );
    await env.dispose();
  });

  test("a stale linked worktree waits for consent; a vanished one is pruned", async () => {
    const env = await fresh((world) => {
      world.add(`${WORKSPACE}/main`, 1, START);
      world.add(`${WORKSPACE}/main-wt`, 45, START, { main: `${WORKSPACE}/main`, branch: "feat" });
      world.vanished.add(`${WORKSPACE}/gone-wt`);
    });
    for (const scope of [ALL, project(`${WORKSPACE}/main`), project(`${WORKSPACE}/main-wt`)]) {
      const found = await sameAsBefore(
        env,
        "a stale linked worktree waits for consent; a vanished one is pruned",
        scope,
      );
      assert.deepEqual(kinds(found), ["PruneWorktrees main", "RemoveWorktree main-wt"]);
    }
    await sameAsBefore(env, "a stale linked worktree waits for consent; a vanished one is pruned", {
      _tag: "Worktree",
      path: AbsolutePath.make(`${WORKSPACE}/main-wt`),
    });
    await env.dispose();
  });

  test("a scope limits the proposals to what is under it", async () => {
    const env = await fresh((world) => {
      world.add(`${WORKSPACE}/one`, 120, START);
      world.add(`${WORKSPACE}/two`, 120, START);
    });
    const found = await sameAsBefore(
      env,
      "a scope limits the proposals to what is under it",
      project(`${WORKSPACE}/two`),
    );
    assert.deepEqual(kinds(found), ["Archive two", "GitGc two", "TrashOriginal two"]);
    await env.dispose();
  });

  test("an archive older than its repository's last use goes at once (archives driver)", async () => {
    const env = await fresh((world) => world.add(`${WORKSPACE}/back`, 2, START));
    const file = AbsolutePath.make(`${HOME}/Archive/repos/back.tar.zst`);
    env.world.folders.set(`${HOME}/Archive/repos`, 5000);
    env.world.files.set(file, 4000);
    env.world.archives.set(file, { ...env.world.repos.get(`${WORKSPACE}/back`)!, artifacts: [] });
    await env.run(
      Effect.gen(function* () {
        yield* (yield* Store).addArchive({
          file,
          repo: AbsolutePath.make(`${WORKSPACE}/back`),
          sha256: Sha256Hex.make("0".repeat(64)),
          bytes: Bytes.make(4000),
          createdAt: EpochSeconds.make(START - 10 * DAY),
          origin: { _tag: "Import" },
        });
      }),
    );
    const found = await surveyed(env);
    const stale = found.proposals.find((one) => one.kind === "DeleteArchive");
    assert.deepEqual(stale?.targets, [file]);
    assert.equal(stale === undefined ? null : toStep(stale)?.spec._tag, "DriverChore");
    const owner = found.owned.find((view) => view.owner.driver === "archives");
    assert.equal(owner?.total.bytes, 5000);
    assert.ok(stale !== undefined);
    const verdict = await inMachine(
      env,
      archivesDriver.verify(stale, { map: found.map, home: HOME, running: [], attended: false }),
    );
    assert.deepEqual(verdict, { _tag: "Go" });
    await inMachine(env, archivesDriver.execute(stale));
    assert.equal(env.world.archives.has(file), false);
    const left = await env.run(
      Effect.gen(function* () {
        return yield* (yield* Store).presentArchives;
      }),
    );
    assert.equal(left.size, 0);
    await env.dispose();
  });
});

describe("repos driver: one owner per project", () => {
  test("a project's folders, .git and build products add up to its bytes once", async () => {
    const env = await fresh((world) => {
      world.add(`${WORKSPACE}/app`, 1, START, { artifacts: [`${WORKSPACE}/app/node_modules`] });
      world.add(`${WORKSPACE}/app/.wt/feat`, 1, START, {
        main: `${WORKSPACE}/app`,
        branch: "feat",
        bytes: 3000,
        artifacts: [`${WORKSPACE}/app/.wt/feat/dist`],
      });
      world.add(`${WORKSPACE}/app/vendored`, 1, START, { bytes: 500 });
      world.folders.set(`${WORKSPACE}/app/.git`, 2000);
    });
    lists(env, {
      [`${WORKSPACE}/app`]: ["package.json", "node_modules"],
      [`${WORKSPACE}/app/.wt/feat`]: ["package.json", "dist"],
    });
    const found = await surveyed(env);
    const view = found.owned.find((one) => one.owner.key === `${WORKSPACE}/app`);
    assert.ok(view !== undefined);
    assert.equal(view.total.bytes, 10_000 - 500);
    assert.deepEqual(projectBreakdown(view), {
      main: `${WORKSPACE}/app`,
      git: 2000,
      workingTree: 10_000 - 2000 - 3000 - 500 - 1000,
      worktrees: new Map([[`${WORKSPACE}/app/.wt/feat`, 2000]]),
      artifacts: 2000,
      ignored: 0,
      complete: true,
    });
    // The nested repository is a project of its own.
    assert.ok(found.owned.some((one) => one.owner.key === `${WORKSPACE}/app/vendored`));
    await env.dispose();
  });

  test("a worktree removed whole frees its build products once, and nothing inside more", async () => {
    const env = await fresh((world) => {
      world.add(`${WORKSPACE}/main`, 1, START);
      world.add(`${WORKSPACE}/main-wt`, 45, START, {
        main: `${WORKSPACE}/main`,
        branch: "feat",
        bytes: 4000,
        artifacts: [`${WORKSPACE}/main-wt/node_modules`],
      });
    });
    lists(env, { [`${WORKSPACE}/main-wt`]: ["package.json", "node_modules"] });
    const found = await surveyed(env);
    const view = found.owned.find((one) => one.owner.key === `${WORKSPACE}/main`);
    assert.ok(view !== undefined);
    assert.deepEqual(projectReclaim(view, found.proposals), {
      repo: 0,
      worktrees: 3000,
      artifacts: 1000,
    });
    await env.dispose();
  });

  test("an agent's worktree outside the scan roots belongs to its project, which gets no steps of its own", async () => {
    const away = `${HOME}/Elsewhere/app`;
    const agent = `${HOME}/.local/share/opencode/worktree/abc123`;
    const env = await fresh((world) => {
      world.add(away, 200, START);
      world.add(`${agent}/feat`, 200, START, { main: away, branch: "feat", bytes: 700 });
    });
    const found = await surveyed(env, {
      folders: { [`${HOME}/.local/share/opencode/worktree`]: ["abc123"], [agent]: ["feat"] },
    });
    const view = found.owned.find((one) => one.owner.key === away);
    assert.deepEqual(
      view?.claims.map(({ claim }) => [claim.path, claim.facet]),
      [
        [away, "Repo"],
        [`${agent}/feat`, "Worktree"],
      ],
    );
    assert.deepEqual(kinds(found), []);
    await env.dispose();
  });

  test("Mole's evidence: a vendor folder is a build product only beside composer.json", async () => {
    const env = await fresh((world) =>
      world.add(`${WORKSPACE}/php`, 40, START, {
        artifacts: [`${WORKSPACE}/php/vendor`, `${WORKSPACE}/go/vendor`],
      }),
    );
    env.world.add(`${WORKSPACE}/go`, 40, START, { artifacts: [`${WORKSPACE}/go/vendor`] });
    const found = await surveyed(env, {
      folders: {
        [`${WORKSPACE}/php`]: ["composer.json", "vendor"],
        [`${WORKSPACE}/go`]: ["go.mod", "vendor"],
      },
    });
    const products = [...found.map.claims.values()]
      .filter((claim) => claim.facet === "BuildProducts" || claim.facet === "Dependencies")
      .map((claim) => [claim.path, claim.node]);
    // Composer's dependencies: no composer.lock, so its fallback names it.
    assert.deepEqual(products, [
      [`${WORKSPACE}/php/vendor`, `dependencies:${WORKSPACE}/php#composer`],
    ]);
    await env.dispose();
  });
});
