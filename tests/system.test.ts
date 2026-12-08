// The system services against the real tools, in a temporary directory: git's
// facts and worktrees, artifacts, archives and the lock.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, test } from "vitest";
import { Effect, Exit, Layer } from "effect";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { SKIP_DIRS } from "../src/engine/drivers/repos/policy.ts";
import { artifactRules } from "../src/engine/rules/repos.ts";

const ARTIFACT_NAMES: ReadonlySet<string> = new Set(artifactRules.map((rule) => rule.name));
import { Archiver } from "../src/system/Archiver.ts";
import { Disk } from "../src/system/Disk.ts";
import { Git } from "../src/system/Git.ts";
import { Lock } from "../src/system/Lock.ts";
import { makeRepo, sh } from "./support/git.ts";
import { macOnly } from "./support/macOnly.ts";
import { Places } from "../src/system/Places.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "mac-cleanup-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const old = new Date("2020-01-01T00:00:00Z");

// A repository whose files, like its commit, date from 2020-01-01.
const oldRepo = (name: string) => {
  const repo = makeRepo(join(root, name), { ".gitignore": "node_modules/\ndist/\n", "a.txt": "a" });
  for (const file of [".gitignore", "a.txt"]) utimesSync(join(repo, file), old, old);
  return repo;
};

const live = <A, E>(effect: Effect.Effect<A, E, Git | Disk | Archiver>) =>
  Effect.runPromise(
    Effect.provide(effect, [
      Git.Live,
      Disk.Live.pipe(Layer.provide(Places.local(AbsolutePath.make(root)))),
      Archiver.Live,
    ]),
  );

describe("git", () => {
  test("facts: last activity is the newest of the commit and the files git sees", async () => {
    const repo = oldRepo("facts");
    const before = await live(Git.use((git) => git.facts(repo)));
    assert.equal(before.lastActivity, Math.floor(old.getTime() / 1000));
    assert.equal(before.dirty, false);
    mkdirSync(join(repo, "node_modules"));
    writeFileSync(join(repo, "node_modules/x.js"), "ignored");
    const ignoredOnly = await live(Git.use((git) => git.facts(repo)));
    assert.equal(ignoredOnly.lastActivity, before.lastActivity, "ignored files are not activity");
    writeFileSync(join(repo, "b.txt"), "new");
    const touched = await live(Git.use((git) => git.facts(repo)));
    assert.ok(touched.lastActivity > before.lastActivity);
    assert.equal(touched.dirty, true);
  });

  test("artifacts: only ignored directories with a known name and no tracked file", async () => {
    const repo = oldRepo("artifacts");
    for (const dir of ["node_modules", "dist", "notes"]) mkdirSync(join(repo, dir));
    writeFileSync(join(repo, "node_modules/x.js"), "x");
    writeFileSync(join(repo, "dist/out.js"), "x");
    writeFileSync(join(repo, "notes/n.md"), "x");
    sh(repo, "add", "-f", "dist/out.js");
    const found = await live(Git.use((git) => git.artifactDirs(repo, ARTIFACT_NAMES)));
    assert.deepEqual(found, [join(repo, "node_modules")]);
  });

  test("worktrees: linked ones with their branch, and git's word when one vanished", async () => {
    const repo = oldRepo("main");
    const kept = join(root, "main-kept");
    const gone = join(root, "main-gone");
    sh(repo, "worktree", "add", "-q", "-b", "kept", kept);
    sh(repo, "worktree", "add", "-q", "-b", "gone", gone);
    rmSync(gone, { recursive: true, force: true });
    const worktrees = await live(Git.use((git) => git.worktrees(repo)));
    const rows = worktrees.map((w) => [w.path, w.branch, w.prunable]);
    assert.deepEqual(
      rows.toSorted((x, y) => String(x[0]).localeCompare(String(y[0]))),
      [
        [gone, "gone", true],
        [kept, "kept", false],
      ],
    );
    const found = await live(
      Disk.use((disk) => disk.findRepos([AbsolutePath.make(root)], SKIP_DIRS)),
    );
    assert.ok(found.some((r) => r.path === kept && r.linked));
    assert.ok(found.some((r) => r.path === repo && !r.linked));
  });
});

describe("archiver", () => {
  test("an archive leaves artifacts out, verifies, and unpacks to the same files", async () => {
    const repo = oldRepo("archived");
    mkdirSync(join(repo, "node_modules"));
    writeFileSync(join(repo, "node_modules/big.js"), "x".repeat(1000));
    const file = AbsolutePath.make(join(root, "archives/archived.tar.zst"));
    const made = await live(
      Archiver.use((a) => a.create(repo, file, [AbsolutePath.make(join(repo, "node_modules"))])),
    );
    await live(Archiver.use((a) => a.verify(file, "archived", made.sha256)));
    const listing = execFileSync("tar", ["--zstd", "-tf", file], { encoding: "utf8" });
    assert.ok(listing.includes("archived/a.txt"));
    assert.ok(!listing.includes("node_modules"));
    rmSync(repo, { recursive: true, force: true });
    await live(Archiver.use((a) => a.extract(file, AbsolutePath.make(root))));
    assert.equal(execFileSync("cat", [join(repo, "a.txt")], { encoding: "utf8" }), "a");
  });

  test("an archive that changed after it was made does not verify", async () => {
    const repo = oldRepo("tampered");
    const file = AbsolutePath.make(join(root, "archives/tampered.tar.zst"));
    const made = await live(Archiver.use((a) => a.create(repo, file, [])));
    writeFileSync(file, "garbage");
    const outcome = await live(
      Effect.exit(Archiver.use((a) => a.verify(file, "tampered", made.sha256))),
    );
    assert.ok(Exit.isFailure(outcome));
  });
});

const lockFile = join(root, "state/cleanup.lock");
const acquire = Lock.use((lock) => lock.acquire);
const isHeld = Lock.use((lock) => lock.isHeld);
const tryAcquire = Effect.exit(Effect.scoped(acquire));

const whileHeld = Effect.scoped(
  Effect.gen(function* () {
    yield* acquire;
    return { refused: yield* tryAcquire, seen: yield* isHeld };
  }),
);

describe("lock", () => {
  macOnly("the lock is open(2)'s O_EXLOCK, which Linux does not have")(
    "a second holder is refused until the first one lets go",
    async () => {
      const program = Effect.gen(function* () {
        const during = yield* whileHeld;
        return { ...during, after: yield* tryAcquire, heldAfter: yield* isHeld };
      });
      const result = await Effect.runPromise(Effect.provide(program, Lock.layer(lockFile)));
      assert.ok(Exit.isFailure(result.refused));
      assert.equal(result.seen, true);
      assert.ok(Exit.isSuccess(result.after));
      assert.equal(result.heldAfter, false);
    },
  );
});
