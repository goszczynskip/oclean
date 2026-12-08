// The runtimes driver: nvm found through $NVM_DIR (with a trailing slash), a
// symlinked ~/.nvm and ~/.config/nvm is one nvm; a version reached from two
// nvm folders is claimed once and in use when either uses it; the default
// and what PATH runs are never offered, and an alias nvm alone can resolve
// keeps every version; rustup's default/active and pyenv's global are never
// offered; a manager that does not answer keeps everything; mise prunes by
// itself; and verify stops an uninstall whose version is in use now.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { runtimesDriver } from "../src/engine/drivers/runtimes/driver.ts";
import {
  resolveNvmAlias,
  rustupInUse,
  toolVersions,
} from "../src/engine/drivers/runtimes/versions.ts";
import { runtimesRules } from "../src/engine/rules/runtimes.ts";
import { at, HOME } from "./support/constants.ts";
import {
  checkGuards,
  type Sizes,
  surveyOf,
  type TestHost,
  verifyOn,
} from "./support/engineWorld.ts";
import { guardCoverage } from "./support/guardStops.ts";

const NVM = at(".config/nvm");
const NODE = `${NVM}/versions/node`;
const OTHER = at(".nvm");
const PATH = `/usr/bin:${NODE}/v24.12.0/bin`;

const nvmFolders = {
  [at(".config")]: ["nvm"],
  [NVM]: ["nvm.sh", "versions", "alias"],
  [`${NVM}/alias`]: ["default"],
  [NODE]: ["v18.20.4", "v20.11.1", "v24.12.0"],
  [OTHER]: ["versions"],
  [`${OTHER}/versions/node`]: ["v16.0.0", "v18.20.4"],
};

const nvmHost = (extra: TestHost = {}): TestHost => ({
  env: { NVM_DIR: `${NVM}/`, PATH },
  texts: { [`${NVM}/alias/default`]: "20\n" },
  // ~/.nvm's v18 is a symlink to ~/.config/nvm's.
  links: { [`${OTHER}/versions/node/v18.20.4`]: `${NODE}/v18.20.4` },
  folders: nvmFolders,
  ...extra,
});

const sizes: Sizes = { [HOME]: 10_000_000, [NVM]: 300_000, [`${NODE}/v18.20.4`]: 100_000 };

const run = (host: TestHost) =>
  surveyOf({ drivers: [runtimesDriver], rules: runtimesRules, host, sizes });

const offered = async (host: TestHost) =>
  (await run(host)).proposals
    .filter((one) => one.kind === "UninstallRuntime")
    .map((one) => one.targets[0]);

describe("reading the managers", () => {
  test("nvm aliases: a version prefix, node, or unknown", () => {
    const installed = ["v18.20.4", "v20.11.1", "v20.9.0"];
    assert.equal(resolveNvmAlias("20", installed), "v20.11.1");
    assert.equal(resolveNvmAlias("node", installed), "v20.11.1");
    assert.equal(resolveNvmAlias("lts/*", installed), null);
  });

  test("rustup marks the toolchains in use", () => {
    const said =
      "stable-aarch64-apple-darwin (active, default)\nnightly-aarch64-apple-darwin\n1.70-aarch64-apple-darwin (override)\n";
    assert.deepEqual(rustupInUse(said), [
      "stable-aarch64-apple-darwin",
      "1.70-aarch64-apple-darwin",
    ]);
  });

  test(".tool-versions names each tool's versions, comments aside", () => {
    assert.deepEqual(
      [...toolVersions("nodejs 20.11.1 18.19.0 # two\n\npython 3.12.4\n")],
      [
        ["nodejs", ["20.11.1", "18.19.0"]],
        ["python", ["3.12.4"]],
      ],
    );
  });
});

describe("nvm", () => {
  test("$NVM_DIR with a trailing slash and ~/.config/nvm are one nvm; default and PATH stay", async () => {
    const found = await run(nvmHost());
    const owners = new Set(found.owned.map((view) => view.owner.key));
    assert.deepEqual([...owners].toSorted(), [`nvm:${NVM}`, `nvm:${OTHER}`]);
    const uninstalls = found.proposals.filter((one) => one.kind === "UninstallRuntime");
    // ~/.nvm has no nvm.sh to uninstall its v16 with: it stays.
    assert.deepEqual(
      uninstalls.map((one) => one.targets[0]),
      [`${NODE}/v18.20.4`],
    );
    const v18 = uninstalls.find((one) => one.targets[0] === `${NODE}/v18.20.4`);
    // Uninstalled by the nvm it lives in, whatever folder it was reached from.
    assert.deepEqual(v18?.effect._tag === "ToolCommand" ? v18.effect.argv.slice(-2) : [], [
      NVM,
      "v18.20.4",
    ]);
    assert.ok(v18?.guards.some((guard) => guard._tag === "NoOpenHandles"));
  });

  test("a version reached from two nvm folders is claimed once, and in use when either uses it", async () => {
    const found = await run(
      nvmHost({ env: { NVM_DIR: NVM, PATH: `${OTHER}/versions/node/v18.20.4/bin` } }),
    );
    assert.deepEqual(
      found.map.conflicts.filter((one) => one.path.includes("v18")),
      [],
    );
    const owners = [...found.map.claims.values()].filter((claim) =>
      claim.path.endsWith("v18.20.4"),
    );
    assert.equal(owners.length, 1);
    assert.equal(owners[0]?.owner.key, `nvm:${NVM}`);
    const targets = found.proposals.map((one) => one.targets[0]);
    assert.ok(!targets.includes(`${NODE}/v18.20.4` as (typeof targets)[number]));
  });

  test("an alias only nvm can resolve (lts/*) keeps every version", async () => {
    const host = nvmHost();
    const found = await offered({
      ...host,
      texts: { [`${NVM}/alias/default`]: "lts/*\n" },
    });
    assert.ok(found.every((path) => !path.startsWith(NODE)));
  });

  test("without nvm.sh nothing is uninstalled", async () => {
    const found = await offered(
      nvmHost({ folders: { ...nvmFolders, [NVM]: ["versions", "alias"], [OTHER]: [] } }),
    );
    assert.deepEqual(found, []);
  });

  test("a version put on PATH since it was planned stays", async () => {
    const found = await run(nvmHost());
    const v18 = found.proposals.find((one) => one.targets[0] === `${NODE}/v18.20.4`);
    assert.ok(v18);
    const later = { host: nvmHost({ env: { NVM_DIR: NVM, PATH: `${NODE}/v18.20.4/bin` } }), sizes };
    assert.deepEqual(await verifyOn(runtimesDriver, v18, found.map, later), {
      _tag: "Stop",
      reasons: ["it is in use now"],
    });
    assert.deepEqual(await verifyOn(runtimesDriver, v18, found.map, { host: nvmHost(), sizes }), {
      _tag: "Go",
    });
  });
});

const rustup = (said: string | null): TestHost => ({
  answers: said === null ? {} : { "rustup toolchain list": said },
  folders: {
    [at(".rustup")]: ["toolchains", "downloads"],
    [at(".rustup/toolchains")]: [
      "stable-aarch64-apple-darwin",
      "nightly-aarch64-apple-darwin",
      "1.70-aarch64-apple-darwin",
    ],
  },
});

describe("rustup and pyenv", () => {
  test("rustup's default and active toolchains stay; others are uninstalled with rustup", async () => {
    const found = await run(rustup("stable-aarch64-apple-darwin (active, default)\n"));
    const uninstalls = found.proposals.filter((one) => one.kind === "UninstallRuntime");
    assert.deepEqual(
      uninstalls.map((one) => (one.effect._tag === "ToolCommand" ? one.effect.argv.join(" ") : "")),
      [
        "rustup toolchain uninstall nightly-aarch64-apple-darwin",
        "rustup toolchain uninstall 1.70-aarch64-apple-darwin",
      ],
    );
  });

  test("a rustup that does not answer keeps every toolchain", async () => {
    assert.deepEqual(await offered(rustup(null)), []);
  });

  test("pyenv's global version, $PYENV_VERSION and a version holding virtualenvs stay", async () => {
    const versions = at(".pyenv/versions");
    const found = await offered({
      env: { PYENV_VERSION: "3.11.9" },
      answers: {
        "pyenv global": "3.12.4\n",
      },
      // pyenv-virtualenv's link to an environment inside 3.10.14.
      links: { [`${versions}/work`]: `${versions}/3.10.14/envs/work` },
      folders: {
        [at(".pyenv")]: ["versions"],
        [versions]: ["3.9.19", "3.10.14", "3.11.9", "3.12.4", "work"],
        [`${versions}/3.10.14/envs`]: ["work"],
      },
    });
    assert.deepEqual(found, [`${versions}/3.9.19`]);
  });
});

describe("asdf and mise", () => {
  test("asdf keeps the global .tool-versions; mise prunes by itself, never one version", async () => {
    const found = await run({
      answers: {
        "asdf --version": "0.16",
        "mise --version": "2026.1",
      },
      texts: { [at(".tool-versions")]: "nodejs 20.11.1\n" },
      folders: {
        [HOME]: [".tool-versions", ".asdf", ".local"],
        [at(".asdf/installs")]: ["nodejs"],
        [at(".asdf/installs/nodejs")]: ["20.11.1", "18.19.0"],
        [at(".local/share/mise/installs")]: ["python"],
        [at(".local/share/mise/installs/python")]: ["3.12.4"],
      },
    });
    const asdf = found.proposals.filter((one) => one.owner.key === "asdf");
    assert.deepEqual(
      asdf.map((one) => (one.effect._tag === "ToolCommand" ? one.effect.argv.join(" ") : "")),
      ["asdf uninstall nodejs 18.19.0"],
    );
    const mise = found.proposals.filter((one) => one.owner.key === "mise");
    assert.deepEqual(
      mise.map((one) => [one.kind, one.frees._tag]),
      [["PruneRuntimes", "Unknown"]],
    );
  });
});

describe("law GD1: every guard the driver plans stops its step", () => {
  const coverage = guardCoverage(runtimesDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    await checkGuards(coverage, {
      drivers: [runtimesDriver],
      rules: runtimesRules,
      host: nvmHost(),
      sizes,
    });
    // rustup's downloads (a rule: their contents) and mise, which prunes by itself.
    const downloads = at(".rustup/downloads");
    const toolchains = rustup("stable-aarch64-apple-darwin (active, default)\n");
    await checkGuards(coverage, {
      drivers: [runtimesDriver],
      rules: runtimesRules,
      host: {
        ...toolchains,
        answers: { ...toolchains.answers, "mise --version": "2026.1" },
        folders: {
          ...toolchains.folders,
          [downloads]: ["rust-1.80.tar.xz"],
          [at(".local/share/mise/installs")]: ["python"],
          [at(".local/share/mise/installs/python")]: ["3.12.4"],
        },
      },
      sizes: { ...sizes, [downloads]: 5_000, [`${downloads}/rust-1.80.tar.xz`]: 5_000 },
    });
  });
});
