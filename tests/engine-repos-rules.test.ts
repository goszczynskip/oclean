// The owner's own build-product rules (config.json repos.artifact_rules, and
// repos.artifact_rules_disabled for built-ins) go through the same matcher as the
// built-in ones, after git's word, which no rule loosens: anything tracked is
// never touched. Folders git ignores that no rule names are offered only
// for idle repositories, never ticked in advance, biggest first, never if
// they look like secrets.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { type Config, resolveConfig } from "../src/domain/config.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { configDiff, formatConfigChange } from "../src/domain/configDiff.ts";
import { artifactsOf } from "../src/engine/drivers/repos/artifacts.ts";
import type { ReposEnvApi } from "../src/engine/drivers/repos/env.ts";
import { ignoredOf } from "../src/engine/drivers/repos/ignored.ts";
import { reposDriver } from "../src/engine/drivers/repos/driver.ts";
import { Host } from "../src/engine/host.ts";
import { modeOf, preselectOf } from "../src/engine/modes.ts";
import { Git } from "../src/system/Git.ts";
import { fresh, inMachine, kinds, lists, surveyed } from "./support/repos.ts";
import { configFile, START, WORKSPACE } from "./support/world.ts";
import { HOME } from "./support/constants.ts";
import { sh } from "./support/git.ts";
import { Places } from "../src/system/Places.ts";

describe("artifact rules from config.json", () => {
  test("a rule of the owner's adds a language: Elixir's _build beside mix.exs", async () => {
    const app = `${WORKSPACE}/phoenix`;
    const env = await fresh((world) => world.add(app, 40, START, { artifacts: [`${app}/_build`] }));
    lists(env, { [app]: [".git", "mix.exs", "_build"] });
    assert.deepEqual(kinds(await surveyed(env)), ["GitGc phoenix"]);
    await env.setConfig({
      repos: {
        artifact_rules: [{ name: "_build", when: { sibling: ["mix.exs"] }, label: "Elixir build" }],
      },
    });
    assert.deepEqual(kinds(await surveyed(env)), ["GitGc phoenix", "RemoveArtifacts phoenix"]);
    await env.dispose();
  });

  test("a built-in rule turned off is not applied", async () => {
    const web = `${WORKSPACE}/web`;
    const env = await fresh((world) => world.add(web, 40, START, { artifacts: [`${web}/dist`] }));
    lists(env, { [web]: [".git", "package.json", "dist"] });
    assert.deepEqual(kinds(await surveyed(env)), ["GitGc web", "RemoveArtifacts web"]);
    await env.setConfig({ repos: { artifact_rules_disabled: ["dist"] } });
    assert.deepEqual(kinds(await surveyed(env)), ["GitGc web"]);
    await env.dispose();
  });

  test("a rule never makes a secrets-like folder a build product", async () => {
    const app = `${WORKSPACE}/app`;
    const env = await fresh((world) => world.add(app, 40, START, { artifacts: [`${app}/.env.d`] }));
    lists(env, { [app]: [".git", "package.json", ".env.d"] });
    await env.setConfig({
      repos: { artifact_rules: [{ name: ".env.d", when: { indicator: true } }] },
    });
    assert.deepEqual(kinds(await surveyed(env)), ["GitGc app"]);
    await env.dispose();
  });

  test("the rules are part of what configDiff reports", () => {
    const changes = configDiff(configFile, {
      ...configFile,
      repos: {
        ...configFile.repos,
        artifact_rules: [{ name: "_build", when: { sibling: ["mix.exs"] } }],
        artifact_rules_disabled: ["out"],
      },
    });
    assert.deepEqual(
      changes.map((change) => formatConfigChange(change)),
      ["repos.artifact_rules: +_build (sibling: mix.exs)", "repos.artifact_rules_disabled: +out"],
    );
  });
});

// A real repository: git's own answer on what is tracked.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "mac-cleanup-artifacts-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const realRepo = () => {
  const repo = join(scratch, "real");
  mkdirSync(join(repo, "uploads"), { recursive: true });
  mkdirSync(join(repo, "cache"), { recursive: true });
  sh(scratch, "init", "-q", repo);
  writeFileSync(join(repo, ".gitignore"), "uploads/\ncache/\n");
  writeFileSync(join(repo, "package.json"), "{}");
  writeFileSync(join(repo, "uploads/kept.txt"), "tracked");
  writeFileSync(join(repo, "cache/blob"), "untracked");
  sh(repo, "add", ".gitignore", "package.json");
  sh(repo, "add", "-f", "uploads/kept.txt");
  return AbsolutePath.make(repo);
};

const realEnv = (config: Config) =>
  Effect.gen(function* () {
    const git = yield* Git;
    // Only what artifactsOf and ignoredOf read.
    return { config: Effect.succeed(config.repos), git } as unknown as ReposEnvApi;
  });

describe("git's word first", () => {
  test("a rule cannot make a folder with a tracked file a build product, nor offer it", async () => {
    const repo = realRepo();
    const config = resolveConfig(
      {
        ...configFile,
        repos: {
          ...configFile.repos,
          artifact_rules: [
            { name: "uploads", when: { indicator: true } },
            { name: "cache", when: { indicator: true } },
          ],
        },
      },
      HOME,
    );
    const found = await Effect.runPromise(
      Effect.gen(function* () {
        const env = yield* realEnv(config);
        const products = yield* artifactsOf(env, repo);
        const unknown = yield* ignoredOf(env, repo, new Set());
        return { products, unknown };
      }).pipe(
        Effect.provide(
          Layer.mergeAll(Git.Live, Host.live).pipe(Layer.provideMerge(Places.local(HOME))),
        ),
      ),
    );
    assert.deepEqual(found.products, [join(repo, "cache")]);
    // uploads/ holds a tracked file: neither a build product nor unknown.
    assert.deepEqual(found.unknown, []);
  });
});

const app = `${WORKSPACE}/app`;
const MB = 1_000_000;

// git's answers for an idle repository with three ignored folders and secrets.
const gitSays = (tracked: string | null = null) => ({
  [`git -C ${app} ls-files --others --ignored --exclude-standard --directory -z`]:
    "uploads/\0small/\0.aws/\0.env.local/\0node_modules/\0",
  ...Object.fromEntries(
    ["uploads", "small", ".aws", ".env.local", "node_modules"].map((name) => [
      `git -C ${app} ls-files -- ${app}/${name}`,
      name === tracked ? `${name}/file\n` : "",
    ]),
  ),
  [`git -C ${app} check-ignore -q ${app}/uploads`]: "",
});

const ignoredWorld = async (idleDays = 40) => {
  const env = await fresh((world) =>
    world.add(app, idleDays, START, { bytes: 500 * MB, artifacts: [`${app}/node_modules`] }),
  );
  env.world.folders.set(`${app}/uploads`, 80 * MB);
  env.world.folders.set(`${app}/small`, 10 * MB);
  env.world.folders.set(`${app}/.aws`, 90 * MB);
  env.world.folders.set(`${app}/.env.local`, 70 * MB);
  lists(env, { [app]: [".git", "package.json", "node_modules", "uploads", "small"] });
  return env;
};

describe("ignored by git, but no rule names it", () => {
  test("the biggest are offered, never ticked in advance: High risk, to the Trash", async () => {
    const env = await ignoredWorld();
    const found = await surveyed(env, { answers: gitSays() });
    const deeper = found.proposals.filter((one) => one.kind === "TrashIgnored");
    assert.deepEqual(
      deeper.map((one) => one.targets),
      [[`${app}/uploads`]],
    );
    const [offer] = deeper;
    assert.ok(offer !== undefined);
    assert.equal(offer.preselect, false);
    assert.equal(preselectOf(offer), false);
    assert.equal(offer.risk, "High");
    assert.equal(offer.consent, "Required");
    assert.deepEqual(offer.effect, { _tag: "Trash", paths: [`${app}/uploads`] });
    assert.match(offer.why, /ignored by git, not a known build folder — tick to remove/);
    // Every repos action is its item's only mode.
    assert.ok(found.proposals.every((one) => modeOf(one) === "Default"));
    await env.dispose();
  });

  test("secrets-like folders are only reported, however big", async () => {
    const env = await ignoredWorld();
    const found = await surveyed(env, { answers: gitSays() });
    const targets = found.proposals.flatMap((one) => one.targets);
    assert.ok(
      found.proposals
        .filter((one) => one.targets[0] === `${app}/.aws` || one.targets[0] === `${app}/.env.local`)
        .every((one) => one.effect._tag === "ReportOnly"),
    );
    assert.ok(targets.includes(AbsolutePath.make(`${app}/.aws`)));
    assert.ok(
      !found.proposals.some(
        (one) => one.kind === "TrashIgnored" && one.targets[0] !== `${app}/uploads`,
      ),
    );
    await env.dispose();
  });

  test("not offered for a repository in use; checked again before it goes", async () => {
    const busy = await ignoredWorld(3);
    const recent = await surveyed(busy, { answers: gitSays() });
    // Offered for the owner to start, never due, never ticked.
    const early = recent.proposals.filter((one) => one.kind === "TrashIgnored");
    assert.ok(early.length > 0);
    assert.ok(early.every((one) => one.due === false && !preselectOf(one)));
    await busy.dispose();
    const env = await ignoredWorld();
    const found = await surveyed(env, { answers: gitSays() });
    const offer = found.proposals.find((one) => one.kind === "TrashIgnored");
    assert.ok(offer !== undefined);
    const verify = (answers: Record<string, string>) =>
      inMachine(
        env,
        reposDriver.verify(offer, { map: found.map, home: HOME, running: [], attended: true }),
        {
          answers,
        },
      );
    assert.deepEqual(await verify(gitSays()), { _tag: "Go" });
    assert.deepEqual(await verify(gitSays("uploads")), {
      _tag: "Stop",
      reasons: ["it holds a tracked file"],
    });
    await env.dispose();
  });
});
