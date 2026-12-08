// git runs with no user or system config, so nothing of the owner's (signing, hooks, credentials)
// is used.
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { age, DAY_MS, filled, MB, text } from "./files.ts";

const run = promisify(execFile);

export const gitEnv = (home: string, daysAgo: number) => {
  const when = new Date(Date.now() - daysAgo * DAY_MS).toISOString();
  return {
    PATH: "/usr/bin:/bin",
    HOME: home,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    GIT_AUTHOR_DATE: when,
    GIT_COMMITTER_DATE: when,
  };
};

interface Repo {
  readonly home: string;
  readonly path: string;
}

const git = (repo: Repo, daysAgo: number, ...args: ReadonlyArray<string>) =>
  run("/usr/bin/git", ["-C", repo.path, ...args], { env: gitEnv(repo.home, daysAgo) });

const commit = async (repo: Repo, daysAgo: number, file: string, content: string) => {
  await text(join(repo.path, file), content);
  await git(repo, daysAgo, "add", "-A");
  await git(repo, daysAgo, "commit", "--quiet", "-m", `Change ${file}`);
};

// A repository with a package.json and its first commit, `daysAgo`.
const project = async (home: string, name: string, daysAgo: number) => {
  const repo = { home, path: join(home, "Workspace", name) };
  await mkdir(repo.path, { recursive: true });
  await git(repo, daysAgo, "init", "--quiet", "--initial-branch=main");
  await text(join(repo.path, ".gitignore"), "node_modules/\ndist/\n.next/\n");
  await text(join(repo.path, "package.json"), `{ "name": "${name}", "version": "1.0.0" }\n`);
  await commit(repo, daysAgo, "README.md", `# ${name}\n`);
  return repo;
};

const dependencies = (dir: string, mb: number) =>
  filled(join(dir, "node_modules", "left-pad-ultra"), mb * MB);

const shopApi = async (home: string) => {
  const repo = await project(home, "shop-api", 140);
  await commit(repo, 130, "src/index.js", "export const shop = 1;\n");
  const remote = { home, path: join(home, ".remotes", "shop-api.git") };
  await mkdir(remote.path, { recursive: true });
  await run("/usr/bin/git", ["init", "--quiet", "--bare", remote.path], { env: gitEnv(home, 130) });
  await git(repo, 130, "remote", "add", "origin", remote.path);
  await git(repo, 125, "switch", "--quiet", "-c", "feature/merged-cart");
  await commit(repo, 125, "src/cart.js", "export const cart = [];\n");
  await git(repo, 124, "switch", "--quiet", "main");
  await git(repo, 124, "merge", "--quiet", "--no-ff", "-m", "Merge cart", "feature/merged-cart");
  await git(repo, 123, "push", "--quiet", "origin", "main", "feature/merged-cart");
  await git(repo, 120, "branch", "wip/unmerged-search");
  const worktree = join(home, "Workspace", "shop-api-worktrees", "search");
  await git(repo, 120, "worktree", "add", "--quiet", worktree, "wip/unmerged-search");
  await commit({ home, path: worktree }, 100, "src/search.js", "export const search = 0;\n");
  await dependencies(repo.path, 60);
  await filled(join(repo.path, "dist"), 14 * MB);
  await dependencies(worktree, 35);
  await age(worktree, 100);
  await age(repo.path, 120);
};

const blog = async (home: string) => {
  const repo = await project(home, "blog", 260);
  await commit(repo, 240, "posts/hello.md", "Hello.\n");
  await dependencies(repo.path, 45);
  await filled(join(repo.path, ".next"), 25 * MB);
  await age(repo.path, 240);
};

const todoApp = async (home: string) => {
  const repo = await project(home, "todo-app", 3);
  await commit(repo, 1, "src/app.js", "export const todo = [];\n");
  await dependencies(repo.path, 30);
};

const playground = async (home: string) => {
  const repo = { home, path: join(home, "Workspace", "playground", "test-sandbox") };
  await mkdir(repo.path, { recursive: true });
  await git(repo, 200, "init", "--quiet", "--initial-branch=main");
  await commit(repo, 200, "try.js", "console.log(1);\n");
  await filled(join(repo.path, "assets"), 9 * MB);
  await age(repo.path, 200);
};

// Idle for long, but config.json keeps it (repos.keep): its Remove repo is
// shown greyed, with why.
const dotfiles = async (home: string) => {
  const repo = await project(home, "dotfiles", 300);
  await dependencies(repo.path, 12);
  await age(repo.path, 300);
};

export const makeRepos = async (home: string) => {
  await shopApi(home);
  await dotfiles(home);
  await blog(home);
  await todoApp(home);
  await playground(home);
};
