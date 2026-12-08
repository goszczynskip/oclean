// Where the program works (system/Place.ts) and what a program confined to
// another home may do: the environment decoded (a malformed variable stops
// it), the read-only refusal, the confined Trash (a folder under the home,
// never the system's; nothing outside the home), the engine's confinement
// rule for steps, and the CLI refusing every changing command when read-only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, test } from "vitest";
import { promisify } from "node:util";
import { Effect, Exit, Layer } from "effect";
import { AbsolutePath, Bytes } from "../src/domain/primitives.ts";
import type { ActionProposal } from "../src/engine/action.ts";
import { confinedRefusal } from "../src/engine/confinement.ts";
import { Host } from "../src/engine/host.ts";
import { ActionId, ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { moveToFolder } from "../src/system/folderTrash.ts";
import { mayChange, Place, placeOf, readPlace } from "../src/system/Place.ts";
import { Places } from "../src/system/Places.ts";

const run = promisify(execFile);
const scratch = mkdtempSync(join(tmpdir(), "mac-cleanup-place-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const home = AbsolutePath.make("/Users/fixture");

describe("the place", () => {
  test("without variables: the user's home and state, not confined, read-write", () => {
    const place = placeOf({});
    assert.equal(place.home, homedir());
    assert.equal(place.confined, false);
    assert.equal(place.trash, null);
    assert.equal(place.database, join(homedir(), ".local/state/mac-cleanup/cleanup.db"));
    assert.equal(place.readOnly, false);
  });

  test("another home confines it: its own Trash and state under it", () => {
    const place = placeOf({ OCLEAN_HOME: home });
    assert.equal(place.confined, true);
    assert.equal(place.trash, "/Users/fixture/.Trash");
    assert.equal(place.lockFile, "/Users/fixture/.local/state/mac-cleanup/cleanup.lock");
    const elsewhere = placeOf({
      OCLEAN_STATE: AbsolutePath.make("/tmp/state"),
      OCLEAN_READ_ONLY: "1",
    });
    assert.equal(elsewhere.confined, false, "another state alone confines nothing");
    assert.equal(elsewhere.database, "/tmp/state/cleanup.db");
    assert.equal(elsewhere.readOnly, true);
  });

  test("a malformed variable stops it, naming the variable", async () => {
    for (const env of [
      { OCLEAN_HOME: "relative" },
      { OCLEAN_STATE: "/a/../b" },
      { OCLEAN_READ_ONLY: "yes" },
    ]) {
      const exit = await Effect.runPromiseExit(readPlace(env));
      assert.ok(Exit.isFailure(exit), JSON.stringify(env));
      assert.match(String(exit.cause), /OCLEAN_/);
    }
  });

  test("read-only refuses what changes something; read-write lets it through", async () => {
    const refused = await Effect.runPromiseExit(
      mayChange("apply").pipe(Effect.provide(Place.fixed(placeOf({ OCLEAN_READ_ONLY: "1" })))),
    );
    assert.ok(Exit.isFailure(refused));
    assert.match(String(refused.cause), /read-only.*apply refused/);
    const allowed = await Effect.runPromiseExit(
      mayChange("apply").pipe(Effect.provide(Place.fixed(placeOf({})))),
    );
    assert.ok(Exit.isSuccess(allowed));
  });
});

describe("the confined Trash", () => {
  const root = AbsolutePath.make(join(scratch, "home"));
  const folder = AbsolutePath.make(join(root, ".Trash"));
  const file = (name: string) => {
    const path = join(root, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, name);
    return AbsolutePath.make(path);
  };

  test("moves into the home's .Trash, a taken name gets a number", async () => {
    const move = moveToFolder({ home: root, folder });
    await Effect.runPromise(move([file("a/cache")]));
    await Effect.runPromise(move([file("b/cache")]));
    assert.equal(readFileSync(join(folder, "cache"), "utf8"), "a/cache");
    assert.equal(readFileSync(join(folder, "cache 2"), "utf8"), "b/cache");
    assert.ok(!existsSync(join(root, "a/cache")));
  });

  test("refuses what is outside the home, and the Trash itself", async () => {
    const outside = AbsolutePath.make(join(scratch, "outside.txt"));
    writeFileSync(outside, "keep");
    const move = moveToFolder({ home: root, folder });
    assert.ok(Exit.isFailure(await Effect.runPromiseExit(move([outside]))));
    assert.ok(Exit.isFailure(await Effect.runPromiseExit(move([folder]))));
    assert.equal(readFileSync(outside, "utf8"), "keep");
  });

  test("the confined Host trashes into it, never with the system's Trash", async () => {
    const place = placeOf({ OCLEAN_HOME: root });
    const target = file("c/logs");
    const trashed = Effect.gen(function* () {
      return yield* (yield* Host).trash([target]);
    });
    const outcome = await Effect.runPromise(
      trashed.pipe(
        Effect.provide(Host.placed(place).pipe(Layer.provide(Places.local(place.home)))),
      ),
    );
    assert.deepEqual(outcome.moved, [target]);
    assert.equal(readFileSync(join(folder, "logs"), "utf8"), "c/logs");
  });
});

const owner = { driver: DriverId.make("appFootprint"), key: OwnerKey.make("x"), label: "X" };

const action = (kind: string, targets: ReadonlyArray<string>, effect: ActionProposal["effect"]) =>
  ({
    id: ActionId.make(`a/${kind}`),
    owner,
    kind: ActionKind.make(kind),
    targets: targets.map((one) => AbsolutePath.make(one)) as unknown as ActionProposal["targets"],
    effect,
    risk: "Low",
    regenerates: "Rebuilt",
    frees: { _tag: "Known", bytes: Bytes.make(1) },
    facts: {},
    guards: [],
    consent: "Required",
    why: kind,
  }) satisfies ActionProposal;

const paths = (...all: ReadonlyArray<string>) =>
  all.map((one) => AbsolutePath.make(one)) as unknown as readonly [
    AbsolutePath,
    ...Array<AbsolutePath>,
  ];

describe("a confined program's steps", () => {
  const inside = "/Users/fixture/Library/Caches/x";
  const repo = "/Users/fixture/Workspace/app";

  test("act on what is under the home: the Trash, git and rm on its paths", () => {
    assert.equal(
      confinedRefusal(
        action("ClearCaches", [inside], { _tag: "Trash", paths: paths(inside) }),
        home,
      ),
      null,
    );
    const gc = {
      _tag: "ToolCommand",
      argv: ["git", "-C", repo, "gc"],
      cwd: AbsolutePath.make(repo),
    } as const;
    assert.equal(confinedRefusal(action("GitGc", [repo], gc), home), null);
  });

  test("refuse what reaches beyond it", () => {
    const outside = "/Users/owner/Library/Caches/x";
    const cases: ReadonlyArray<readonly [string, ActionProposal]> = [
      [
        "a target outside",
        action("ClearCaches", [outside], { _tag: "Trash", paths: paths(outside) }),
      ],
      [
        "another tool",
        action("PruneStore", [inside], {
          _tag: "ToolCommand",
          argv: ["pnpm", "store", "prune"],
          cwd: null,
        }),
      ],
      [
        "a push",
        action("GitGc", [repo], {
          _tag: "ToolCommand",
          argv: ["git", "-C", repo, "push", "origin", ":b"],
          cwd: null,
        }),
      ],
      [
        "rm outside",
        action("RemoveArtifacts", [repo], {
          _tag: "ToolCommand",
          argv: ["rm", "-rf", "/tmp/x"],
          cwd: null,
        }),
      ],
      ["an eviction", action("Evict", [inside], { _tag: "Evict", paths: paths(inside) })],
      ["an uninstall", action("Uninstall", [inside], { _tag: "Trash", paths: paths(inside) })],
      ["a reset", action("ResetApp", [inside], { _tag: "Trash", paths: paths(inside) })],
      [
        "a remote branch",
        action("DeleteRemoteBranch", [repo], { _tag: "ToolCommand", argv: ["git"], cwd: null }),
      ],
    ];
    for (const [what, one] of cases) assert.notEqual(confinedRefusal(one, home), null, what);
  });
});

describe("the CLI on a read-only place", () => {
  const main = resolve(import.meta.dirname, "../src/main.ts");
  const config = join(scratch, "config.json");
  const example = readFileSync(resolve(import.meta.dirname, "../config.example.json"), "utf8");
  writeFileSync(config, example);
  const env = { ...process.env, OCLEAN_HOME: join(scratch, "cli-home"), OCLEAN_READ_ONLY: "1" };
  const cli = (args: ReadonlyArray<string>) =>
    run(process.execPath, [main, ...args, "--config", config], { env }).then(
      () => ({ code: 0, stderr: "" }),
      (error: { readonly code: number; readonly stderr: string }) => error,
    );

  test("every command that changes something refuses, and the config stays", async () => {
    for (const args of [
      ["apply"],
      ["keep", "/tmp/x"],
      ["config", "--set", '{"a":1}'],
      ["measure"],
      ["answer", "--ask", "a", "--option", "b"],
    ]) {
      const said = await cli(args);
      assert.equal(said.code, 1, args.join(" "));
      assert.match(said.stderr, /read-only \(OCLEAN_READ_ONLY=1\)/, args.join(" "));
    }
    assert.equal(readFileSync(config, "utf8"), example);
  });
});
