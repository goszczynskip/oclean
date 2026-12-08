// What must be closed is closed with the scope that opened it. The database:
// SQLite in WAL mode removes the -wal and -shm files when its last connection
// closes, so they are there while the store's layer lives and gone once its
// scope closes, also when the scope ends by a failure. The lock: held for the
// scope, free after it (tests/system.test.ts has a second holder refused).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Layer } from "effect";
import { afterAll, describe, test } from "vitest";
import { Store } from "../src/store/Store.ts";
import { Lock } from "../src/system/Lock.ts";
import { macOnly } from "./support/macOnly.ts";

const root = mkdtempSync(join(tmpdir(), "oclean-scoped-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sidecars = (file: string) => ({
  wal: existsSync(`${file}-wal`),
  shm: existsSync(`${file}-shm`),
});

// The sidecars while the store's layer is built, and after its scope closed.
const openThenClose = (file: string, inside: Effect.Effect<void, string> = Effect.void) =>
  Effect.gen(function* () {
    let during = { wal: false, shm: false };
    const exit = yield* Effect.exit(
      Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(Store.layer(file));
          during = sidecars(file);
          yield* inside;
        }),
      ),
    );
    return { during, after: sidecars(file), exit };
  });

describe("scoped resources", () => {
  test("the database is open for the store's scope and closed after it", async () => {
    const file = join(root, "a/cleanup.db");
    const { during, after } = await Effect.runPromise(openThenClose(file));
    assert.deepEqual(during, { wal: true, shm: true });
    assert.deepEqual(after, { wal: false, shm: false });
  });

  test("a scope that fails closes the database too", async () => {
    const file = join(root, "b/cleanup.db");
    const { during, after, exit } = await Effect.runPromise(
      openThenClose(file, Effect.fail("boom")),
    );
    assert.ok(Exit.isFailure(exit));
    assert.deepEqual(during, { wal: true, shm: true });
    assert.deepEqual(after, { wal: false, shm: false });
  });

  macOnly("the lock is open(2)'s O_EXLOCK, which Linux does not have")(
    "the lock is held for its scope and free after it",
    async () => {
      const lockFile = join(root, "state/cleanup.lock");
      const program = Effect.gen(function* () {
        const lock = yield* Lock;
        const during = yield* Effect.scoped(Effect.andThen(lock.acquire, lock.isHeld));
        return { during, after: yield* lock.isHeld };
      });
      const seen = await Effect.runPromise(Effect.provide(program, Lock.layer(lockFile)));
      assert.deepEqual(seen, { during: true, after: false });
    },
  );
});
