// `pnpm test`: the unit and integration tests under tests/. The end-to-end
// scenarios have their own config (e2e/vitest.config.ts) and are not part of
// `pnpm check` (e2e/run.ts).
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// `pnpm check` judges the same histories every time: the oracles' random
// campaigns and the plain property tests draw from one fixed seed, so a red
// check is a change's, never a lucky draw's. `pnpm test:random`
// (OCLEAN_RANDOM_SEEDS=1) draws a fresh seed and prints it as an ORACLE_SEED
// line to replay; a seed given as ORACLE_SEED replays that campaign.
const FIXED_SEED = "20261205";
const random = process.env["OCLEAN_RANDOM_SEEDS"] === "1";
const seed = process.env["ORACLE_SEED"] ?? (random ? undefined : FIXED_SEED);

// The window's stores (plugin/src/gui) as the window runs them: Solid's
// browser build, whose effects and memos run (its server build, which Node
// resolves, runs neither). A test that drives a store and its reactivity says
// so in its file name: *.window.test.ts, *.window.oracle.test.ts.
const WINDOW = ["tests/**/*.window.test.ts", "tests/**/*.window.oracle.test.ts"];
const SOLID = join(import.meta.dirname, "plugin/node_modules/solid-js");
const BROWSER = ["browser", "import", "module", "default"];

export default defineConfig({
  test: {
    environment: "node",
    // No test writes diagnostics where it was not told to: a CLI a test starts without a fixture
    // home would write them to the real state folder. The diagnostics tests turn them on.
    env: { OCLEAN_DIAGNOSTICS: "0", ...(seed === undefined ? {} : { ORACLE_SEED: seed }) },
    setupFiles: ["tests/support/seed.ts"],
    // Many tests run git, sqlite and the CLI in real processes.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    projects: [
      { extends: true, test: { name: "node", include: ["tests/**/*.test.ts"], exclude: WINDOW } },
      {
        extends: true,
        resolve: { alias: { "solid-js": SOLID }, conditions: BROWSER },
        ssr: { resolve: { conditions: BROWSER, externalConditions: BROWSER } },
        test: {
          name: "window",
          include: WINDOW,
          server: { deps: { inline: [/solid-js/, /@opencode\/plugin/] } },
        },
      },
    ],
  },
});
