// The Branches service against the real git, in a temporary directory with a
// bare repository as the remote: what it reads of branches, and that its
// deletions refuse what git refuses (a checked-out branch, a remote branch
// that moved).
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, test } from "vitest";
import { Effect, Exit } from "effect";
import { CommitSha } from "../src/domain/primitives.ts";
import { Branches } from "../src/system/Branches.ts";
import { makeRepo, sh } from "./support/git.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "mac-cleanup-branches-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const commit = (repo: string, file: string) => {
  writeFileSync(join(repo, file), file);
  sh(repo, "add", file);
  sh(repo, "commit", "-q", "-m", file);
  return CommitSha.make(sh(repo, "rev-parse", "HEAD"));
};

// A repository on `main` with a remote `origin` that has `main` as its default.
const repoWithRemote = (name: string) => {
  const remote = join(root, `${name}.git`);
  sh(root, "init", "-q", "--bare", "-b", "main", remote);
  const repo = makeRepo(join(root, name));
  sh(repo, "remote", "add", "origin", remote);
  sh(repo, "push", "-q", "-u", "origin", "main");
  sh(repo, "remote", "set-head", "origin", "main");
  return repo;
};

const live = <A, E>(effect: Effect.Effect<A, E, Branches>) =>
  Effect.runPromise(Effect.provide(effect, Branches.Live));
const liveExit = <A, E>(effect: Effect.Effect<A, E, Branches>) =>
  Effect.runPromiseExit(Effect.provide(effect, Branches.Live));

describe("branches", () => {
  test("reads local branches, the checked-out one, the remote's default and stashes", async () => {
    const repo = repoWithRemote("reads");
    sh(repo, "switch", "-q", "-c", "feat");
    const feat = commit(repo, "b.txt");
    writeFileSync(join(repo, "b.txt"), "changed");
    sh(repo, "stash", "-q");
    sh(repo, "switch", "-q", "main");
    const seen = await live(
      Effect.gen(function* () {
        const branches = yield* Branches;
        return {
          local: yield* branches.local(repo),
          checkedOut: yield* branches.checkedOut(repo),
          defaults: yield* branches.defaults(repo),
          stashed: yield* branches.stashed(repo),
        };
      }),
    );
    assert.deepEqual(
      seen.local.map((branch) => branch.name),
      ["feat", "main"],
    );
    assert.equal(seen.local[0]?.head, feat);
    assert.equal(seen.checkedOut, "main");
    assert.deepEqual(seen.defaults, ["main"]);
    assert.deepEqual(seen.stashed, ["feat"]);
  });

  test("one read of the refs: local branches, their upstreams as last fetched, the remotes' defaults", async () => {
    const repo = repoWithRemote("refs");
    sh(repo, "switch", "-q", "-c", "pushed");
    const pushed = commit(repo, "b.txt");
    sh(repo, "push", "-q", "-u", "origin", "pushed");
    sh(repo, "switch", "-q", "-c", "local-only");
    commit(repo, "c.txt");
    const refs = await live(Branches.use((branches) => branches.refs(repo)));
    assert.deepEqual(
      refs.local.map((branch) => branch.name),
      ["local-only", "main", "pushed"],
    );
    assert.deepEqual(refs.defaults, ["main"]);
    assert.deepEqual(refs.tracking.get("pushed"), {
      upstream: "origin/pushed",
      remote: "origin",
      branch: "pushed",
      head: pushed,
    });
    assert.equal(refs.tracking.has("local-only"), false);
    // The single reads say the same.
    const tracking = await live(Branches.use((branches) => branches.tracking(repo)));
    assert.deepEqual(tracking, refs.tracking);
  });

  test("an ancestor reaches its descendant; a later commit does not reach an earlier one", async () => {
    const repo = repoWithRemote("reaches");
    const first = CommitSha.make(sh(repo, "rev-parse", "HEAD"));
    const second = commit(repo, "b.txt");
    const [forward, backward] = await live(
      Effect.gen(function* () {
        const branches = yield* Branches;
        return [
          yield* branches.reaches(repo, first, second),
          yield* branches.reaches(repo, second, first),
        ];
      }),
    );
    assert.equal(forward, true);
    assert.equal(backward, false);
  });

  test("deletes a remote branch only while it is where it was", async () => {
    const repo = repoWithRemote("remote");
    sh(repo, "switch", "-q", "-c", "feat");
    const planned = commit(repo, "b.txt");
    sh(repo, "push", "-q", "-u", "origin", "feat");
    const remote = await live(Branches.use((branches) => branches.remoteOf(repo, "feat")));
    assert.equal(remote, "origin");
    assert.equal(
      await live(Branches.use((branches) => branches.remoteHead(repo, "origin", "feat"))),
      planned,
    );
    commit(repo, "c.txt");
    sh(repo, "push", "-q", "origin", "feat");
    const moved = await liveExit(
      Branches.use((branches) => branches.deleteRemote(repo, "origin", "feat", planned)),
    );
    assert.ok(Exit.isFailure(moved), "a branch pushed to since is not deleted");
    const now = CommitSha.make(sh(repo, "rev-parse", "HEAD"));
    await live(Branches.use((branches) => branches.deleteRemote(repo, "origin", "feat", now)));
    assert.equal(
      await live(Branches.use((branches) => branches.remoteHead(repo, "origin", "feat"))),
      null,
    );
  });

  test("does not delete a branch checked out in a worktree", async () => {
    const repo = repoWithRemote("local");
    const worktree = join(root, "local-feat");
    sh(repo, "worktree", "add", "-q", "-b", "feat", worktree);
    const refused = await liveExit(Branches.use((branches) => branches.deleteLocal(repo, "feat")));
    assert.ok(Exit.isFailure(refused));
    sh(repo, "worktree", "remove", worktree);
    await live(Branches.use((branches) => branches.deleteLocal(repo, "feat")));
    const left = await live(Branches.use((branches) => branches.local(repo)));
    assert.deepEqual(
      left.map((branch) => branch.name),
      ["main"],
    );
  });
});

describe("a remote that asks for credentials", () => {
  test("fails at once instead of prompting, within the time limit", async () => {
    // A server that wants a password for everything.
    const server = createServer((_, response) => {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="test"' });
      response.end();
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    const repo = repoWithRemote("locked");
    sh(repo, "remote", "add", "locked", `http://127.0.0.1:${port}/locked.git`);
    // No credential helper of the owner's is asked.
    sh(repo, "config", "credential.helper", "");
    const started = Date.now();
    const exit = await liveExit(
      Branches.use((branches) => branches.remoteHead(repo, "locked", "main")),
    );
    server.close();
    assert.ok(Exit.isFailure(exit));
    assert.match(String(exit.cause), /terminal prompts disabled/);
    assert.ok(Date.now() - started < 30_000);
  });
});
