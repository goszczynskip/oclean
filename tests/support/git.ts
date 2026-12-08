// Real git repositories for the tests that run git itself.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AbsolutePath } from "../../src/domain/primitives.ts";

// Runs git in `cwd` and returns what it printed, trimmed. Commits are dated
// 2020-01-01, so a repository's facts do not depend on when the test runs;
// local submodules are allowed.
export const sh = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-c", "protocol.file.allow=always", "-C", cwd, ...args], {
    encoding: "utf8",
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
    },
  }).trim();

const ONE_FILE: Readonly<Record<string, string>> = { "a.txt": "a" };

// A repository at `path` on `main`, with `files` as its one commit.
export const makeRepo = (path: string, files = ONE_FILE) => {
  mkdirSync(path, { recursive: true });
  sh(path, "init", "-q", "-b", "main");
  sh(path, "config", "user.email", "test@example.com");
  sh(path, "config", "user.name", "Test");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text);
  sh(path, "add", ".");
  sh(path, "commit", "-q", "-m", "first");
  return AbsolutePath.make(path);
};
