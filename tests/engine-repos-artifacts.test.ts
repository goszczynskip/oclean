// Build products need evidence (rules/repos.ts): Mole's conditions for the
// names it knows, a project indicator next to the folder or above it (up to
// the repository's root, .git not counting) for the others. On purpose this
// differs from the old planner, which went by git's word alone: a `target`
// without Cargo.toml is no longer removed. The claims, RemoveArtifacts and
// what an archive leaves out agree.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  excludedBy,
  executeIn,
  fresh,
  kinds,
  lists,
  ofKind,
  sameAsBefore,
  surveyed,
} from "./support/repos.ts";
import { START, WORKSPACE } from "./support/world.ts";

const rust = `${WORKSPACE}/rust`;

const products = (found: Awaited<ReturnType<typeof surveyed>>) =>
  [...found.map.claims.values()]
    .filter((claim) => claim.facet === "BuildProducts")
    .map((claim) => claim.path.replace(`${WORKSPACE}/`, ""))
    .toSorted();

describe("artifact conditions", () => {
  test("a target folder without Cargo.toml is no longer removed, as the old planner did", async () => {
    const env = await fresh((world) =>
      world.add(rust, 40, START, { artifacts: [`${rust}/target`] }),
    );
    lists(env, { [rust]: [".git", "Makefile.old", "target"] });
    // The old planner removed it: it asked for no evidence.
    const found = await surveyed(env);
    assert.deepEqual(kinds(found), ["GitGc rust"]);
    assert.deepEqual(products(found), []);
    // With Cargo.toml beside it, it goes as before.
    lists(env, { [rust]: [".git", "Cargo.toml", "target"] });
    assert.deepEqual(
      kinds(
        await sameAsBefore(
          env,
          "a target folder without Cargo.toml is no longer removed, as the old planner did",
        ),
      ),
      ["GitGc rust", "RemoveArtifacts rust"],
    );
    await env.dispose();
  });

  test("node_modules only beside package.json", async () => {
    const web = `${WORKSPACE}/web`;
    const env = await fresh((world) =>
      world.add(web, 40, START, { artifacts: [`${web}/node_modules`] }),
    );
    lists(env, { [web]: ["node_modules", "yarn.lock"] });
    assert.deepEqual(kinds(await surveyed(env)), ["GitGc web"]);
    lists(env, { [web]: ["node_modules", "package.json"] });
    assert.deepEqual(kinds(await surveyed(env)), ["GitGc web", "RemoveArtifacts web"]);
    await env.dispose();
  });

  test("a name Mole asks nothing of needs a project indicator here or above, up to the repository", async () => {
    const mono = `${WORKSPACE}/mono`;
    const env = await fresh((world) =>
      world.add(mono, 1, START, {
        artifacts: [`${mono}/packages/ui/dist`, `${mono}/docs/build`],
      }),
    );
    // Only .git at the root, which every repository has: nothing qualifies.
    lists(env, { [mono]: [".git", "packages", "docs"], [`${mono}/packages/ui`]: ["dist"] });
    assert.deepEqual(products(await surveyed(env)), []);
    // The workspace's package.json at the root names both.
    lists(env, { [mono]: [".git", "package.json", "packages", "docs"] });
    assert.deepEqual(products(await surveyed(env)), ["mono/docs/build", "mono/packages/ui/dist"]);
    await env.dispose();
  });

  test("an archive leaves out exactly what removing the rebuildable layers would remove", async () => {
    const old = `${WORKSPACE}/old`;
    const env = await fresh((world) =>
      world.add(old, 120, START, { artifacts: [`${old}/node_modules`, `${old}/target`] }),
    );
    lists(env, { [old]: [".git", "package.json", "node_modules", "target"] });
    const found = await surveyed(env);
    const removal = ofKind(found, "RemoveDependencies");
    assert.deepEqual(removal.targets, [`${old}/node_modules`]);
    assert.ok(!found.proposals.some((one) => one.kind === "RemoveArtifacts"));
    await executeIn(env, ofKind(found, "Archive"));
    assert.deepEqual(excludedBy.get(env.world)?.get(old), [`${old}/node_modules`]);
    await env.dispose();
  });
});
