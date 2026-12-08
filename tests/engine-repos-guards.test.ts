// Law GD1 for the repos and archives drivers (tests/support/guardStops.ts): every guard of every
// step they plan, on each kind of repository the other engine-repos tests set up, stops the step
// when it fails alone.
import { describe, test } from "vitest";
import { Effect } from "effect";
import { AbsolutePath, Bytes, EpochSeconds, Sha256Hex } from "../src/domain/primitives.ts";
import { archivesDriver } from "../src/engine/drivers/archives/driver.ts";
import { reposDriver } from "../src/engine/drivers/repos/driver.ts";
import { Store } from "../src/store/Store.ts";
import { HOME } from "./support/constants.ts";
import { guardCoverage } from "./support/guardStops.ts";
import {
  checkGuardsIn,
  executeIn,
  fresh,
  lists,
  merged,
  ofKind,
  surveyed,
  worktree,
} from "./support/repos.ts";
import { DAY, START, WORKSPACE } from "./support/world.ts";

const repos = guardCoverage(reposDriver);
// Every repository is offered its trashing against an archive; until one is made that stops on its
// own, so those steps are checked in the archive test only.
const unarchived = (found: Awaited<ReturnType<typeof surveyed>>) =>
  found.proposals.filter((one) => one.kind !== "TrashOriginal");
const archives = guardCoverage(archivesDriver);

describe("law GD1: every guard the repos driver plans stops its step", () => {
  test("idle past the artifact age: dependencies, build products, git gc", async () => {
    const web = `${WORKSPACE}/web`;
    const env = await fresh((world) => {
      world.add(web, 40, START, { artifacts: [`${web}/node_modules`] });
      world.add(`${WORKSPACE}/rust`, 40, START, { artifacts: [`${WORKSPACE}/rust/target`] });
    });
    lists(env, {
      [web]: ["package.json", "node_modules"],
      [`${WORKSPACE}/rust`]: ["Cargo.toml", "target"],
    });
    const found = await surveyed(env);
    await checkGuardsIn(repos, env, found, { steps: unarchived(found) });
    await env.dispose();
  });

  test("idle past the archive age: the archive, then the original against it", async () => {
    const env = await fresh((world) => world.add(`${WORKSPACE}/old`, 120, START));
    const found = await surveyed(env);
    const trash = ofKind(found, "TrashOriginal");
    await checkGuardsIn(repos, env, found, {
      steps: found.proposals.filter((one) => one !== trash),
    });
    await executeIn(env, ofKind(found, "Archive"));
    await checkGuardsIn(repos, env, found, { steps: [trash] });
    await env.dispose();
  });

  test("delete rules: repositories trashed unarchived, and those left alone", async () => {
    const env = await fresh((world) => {
      world.add(`${WORKSPACE}/tutorials/react`, 120, START);
      world.add(`${WORKSPACE}/outer`, 120, START);
      world.add(`${WORKSPACE}/outer/inner`, 2, START);
    });
    const found = await surveyed(env);
    await checkGuardsIn(repos, env, found, { steps: unarchived(found) });
    await env.dispose();
  });

  test("left alone: a merged worktree with uncommitted files", async () => {
    const env = await merged();
    const dirty = env.world.repos.get(worktree);
    if (dirty !== undefined) dirty.dirty = true;
    const found = await surveyed(env);
    await checkGuardsIn(repos, env, found, {
      steps: found.proposals.filter((one) => one.kind === "LeftAlone"),
    });
    await env.dispose();
  });

  test("merged pull requests: the worktree, the local and the remote branch", async () => {
    const env = await merged();
    const found = await surveyed(env);
    const branch = ofKind(found, "DeleteLocalBranch");
    const others = unarchived(found).filter((one) => one !== branch);
    await checkGuardsIn(repos, env, found, { steps: others });
    // The branch goes once its worktree has.
    await executeIn(env, ofKind(found, "RemoveWorktree"));
    await checkGuardsIn(repos, env, found, { steps: [branch] });
    await env.dispose();
  });

  test("a vanished worktree is pruned", async () => {
    const env = await fresh((world) => {
      world.add(`${WORKSPACE}/main`, 1, START);
      world.vanished.add(`${WORKSPACE}/gone-wt`);
    });
    const found = await surveyed(env);
    await checkGuardsIn(repos, env, found, { steps: unarchived(found) });
    await env.dispose();
  });

  test("a big folder git ignores and no rule names", async () => {
    const app = `${WORKSPACE}/app`;
    const env = await fresh((world) =>
      world.add(app, 40, START, { bytes: 500_000_000, artifacts: [] }),
    );
    env.world.folders.set(`${app}/uploads`, 80_000_000);
    lists(env, { [app]: [".git", "uploads"] });
    const answers = {
      [`git -C ${app} ls-files --others --ignored --exclude-standard --directory -z`]: "uploads/\0",
      [`git -C ${app} ls-files -- ${app}/uploads`]: "",
      [`git -C ${app} check-ignore -q ${app}/uploads`]: "",
    };
    const found = await surveyed(env, { answers });
    await checkGuardsIn(repos, env, found, { steps: unarchived(found), given: { answers } });
    await env.dispose();
  });
});

describe("law GD1: every guard the archives driver plans stops its step", () => {
  test("an archive older than its repository's last use", async () => {
    const env = await fresh((world) => world.add(`${WORKSPACE}/back`, 2, START));
    const file = AbsolutePath.make(`${HOME}/Archive/repos/back.tar.zst`);
    env.world.folders.set(`${HOME}/Archive/repos`, 5000);
    env.world.files.set(file, 4000);
    const repo = env.world.repos.get(`${WORKSPACE}/back`);
    if (repo !== undefined) env.world.archives.set(file, { ...repo, artifacts: [] });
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
    await checkGuardsIn(archives, env, await surveyed(env));
    await env.dispose();
  });
});
