// The cleanup installed inside a repository the cleanup measures, idle for long, confined to the
// fixture's home:
// - installCopy, as the owner has it (incident 2026-12-05): a git checkout under the scan roots
//   whose plugin/dist is what OpenCode loads and whose src/main.ts is the CLI the plugin runs; a
//   copy of this checkout (src, drizzle, the plugin and its built dist; node_modules linked to
//   this checkout's);
// - installPacked, as a user of the published package may have it: the tarball `npm pack` makes,
//   installed by npm into a project's node_modules beside better-sqlite3, the plugin loaded from
//   there and the CLI its dist/cli.js.
import { execFile } from "node:child_process";
import { cp, lutimes, mkdir, readdir, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { CHECKOUT } from "../support/app.ts";
import { age, DAY_MS } from "./files.ts";
import { gitEnv } from "./repos.ts";

const run = promisify(execFile);

export interface Install {
  // The repository in ~/Workspace that holds it: the checkout, or the project.
  readonly root: string;
  // What OpenCode loads the plugin from.
  readonly plugin: string;
  readonly dist: string;
  // The CLI the plugin runs.
  readonly main: string;
}

const IDLE_DAYS = 120;

export const installCopy = async (home: string): Promise<Install> => {
  const root = join(home, "Workspace", "mac-cleanup");
  const plugin = join(root, "plugin");
  await mkdir(plugin, { recursive: true });
  for (const part of ["src", "drizzle", "package.json"]) {
    await cp(join(CHECKOUT, part), join(root, part), { recursive: true });
  }
  for (const part of ["src", "dist", "package.json"]) {
    await cp(join(CHECKOUT, "plugin", part), join(plugin, part), { recursive: true });
  }
  await writeFile(join(root, ".gitignore"), "node_modules/\ndist/\n");
  const env = gitEnv(home, IDLE_DAYS);
  const git = (...args: ReadonlyArray<string>) =>
    run("/usr/bin/git", ["-C", root, ...args], { env });
  await git("init", "--quiet", "--initial-branch=main");
  await git("add", "-A");
  await git("commit", "--quiet", "-m", "The cleanup, installed");
  await age(root, IDLE_DAYS);
  // Linked after aging: utimes follows a link, and this checkout's own folders stay as they are.
  const when = new Date(Date.now() - IDLE_DAYS * DAY_MS);
  for (const [from, at] of [
    [join(CHECKOUT, "node_modules"), root],
    [join(CHECKOUT, "plugin", "node_modules"), plugin],
  ] as const) {
    await symlink(from, join(at, "node_modules"));
    await lutimes(join(at, "node_modules"), when, when);
    await utimes(at, when, when);
  }
  return { root, plugin, dist: join(plugin, "dist"), main: join(root, "src", "main.ts") };
};

// The packed package in ~/Workspace/tool/node_modules: a project that depends on it, committed
// and idle like any other, its node_modules ignored by git. The tarball is made beside the home.
export const installPacked = async (home: string): Promise<Install> => {
  const packed = join(dirname(home), "pack");
  await mkdir(packed, { recursive: true });
  await run("npm", ["pack", "--pack-destination", packed], { cwd: CHECKOUT });
  const tarball = (await readdir(packed)).find((name) => name.endsWith(".tgz"));
  if (tarball === undefined) throw new Error("npm pack made no tarball");
  const root = join(home, "Workspace", "tool");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "package.json"), '{ "name": "tool", "private": true }\n');
  await writeFile(join(root, ".gitignore"), "node_modules/\n");
  await run("npm", ["install", "--no-audit", "--no-fund", join(packed, tarball)], { cwd: root });
  const env = gitEnv(home, IDLE_DAYS);
  const git = (...args: ReadonlyArray<string>) =>
    run("/usr/bin/git", ["-C", root, ...args], { env });
  await git("init", "--quiet", "--initial-branch=main");
  await git("add", "-A");
  await git("commit", "--quiet", "-m", "A tool that uses oclean");
  await age(root, IDLE_DAYS);
  const plugin = join(root, "node_modules", "@goszczu", "oclean");
  return { root, plugin, dist: join(plugin, "dist"), main: join(plugin, "dist", "cli.js") };
};
