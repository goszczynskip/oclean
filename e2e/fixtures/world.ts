// The config turns on only drivers safe on such a tree; the CLI runs confined to the home
// (src/system/Place.ts).
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { KEPT, makeApps } from "./apps.ts";
import { age, blob, filled, MB } from "./files.ts";
import { makeRepos } from "./repos.ts";

export interface World {
  readonly root: string;
  readonly home: string;
  readonly config: string;
  readonly state: string;
  readonly trash: string;
}

// The drivers a fixture may act with: what they remove is under the home and
// goes to its Trash. Docker, simulators, runtimes, models and merged pull
// requests (which ask GitHub) stay off.
export const fixtureConfig = {
  repos: {
    roots: ["~/Workspace"],
    archive_roots: ["~/Workspace"],
    archive_dir: "~/Archive/repos",
    keep: ["~/Workspace/dotfiles"],
    delete: { paths: ["~/Workspace/playground/**"], names: [] },
    archive_days: 90,
    worktree_days: 30,
    artifact_days: 30,
    delete_remote_branches: false,
    artifact_rules: [],
    artifact_rules_disabled: [],
  },
  apps: { keep: [KEPT.bundleId], unused_days: 90 },
  docker: { unused_days: 30 },
  xcode: { simulator_days: 90 },
  sources: {
    merged_prs: false,
    caches: true,
    packages: true,
    devtools: true,
    docker: false,
    simulators: false,
    runtimes: false,
    models: false,
    downloads: true,
  },
};

const stores = async (home: string) => {
  const npm = join(home, ".npm", "_cacache");
  await filled(npm, 40 * MB);
  await age(npm, 20);
  await filled(join(home, "Library", "Caches", "pip"), 16 * MB);
  await filled(join(home, ".cache", "imagetool"), 11 * MB);
  const derived = join(home, "Library", "Developer", "Xcode", "DerivedData", "Shop-abcdef");
  await filled(derived, 33 * MB);
  await age(derived, 70);
};

const downloads = async (home: string) => {
  const folder = join(home, "Downloads");
  await blob(join(folder, "Installer-3.2.dmg"), 28 * MB);
  await blob(join(folder, "photos-2025.zip"), 19 * MB);
  await blob(join(folder, "notes.txt"), 2_000);
  await age(folder, 160);
};

// Builds the world under `root` (which must be empty or missing).
export const buildWorld = async (root: string): Promise<World> => {
  const home = join(root, "home");
  const state = join(home, ".local", "state", "mac-cleanup");
  await mkdir(state, { recursive: true });
  await makeApps(home);
  await makeRepos(home);
  await stores(home);
  await downloads(home);
  const config = join(root, "config.json");
  await writeFile(config, `${JSON.stringify(fixtureConfig, null, 2)}\n`);
  return { root, home, config, state, trash: join(home, ".Trash") };
};
