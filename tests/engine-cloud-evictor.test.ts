// The macOS CloudEvictor over a scripted machine: the Swift helper is built
// once with xcrun swiftc into the state folder, named by its source's sha256
// (a changed source builds anew); each file is measured before and after, so
// only a file holding no blocks afterwards is freed, by what it held, even
// when the call timed out; the helper's refusals read as the owner reads them
// (changes not uploaded yet, in use); one file kept does not keep the others;
// without a compiler iCloud Drive's files go with brctl and the others are
// kept, "needs Xcode Command Line Tools".
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, test } from "vitest";
import { Effect } from "effect";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { NEEDS_TOOLS } from "../src/engine/evictor.ts";
import {
  type EvictorMachine,
  helperPaths,
  keptAfter,
  makeEvictor,
  refusalOf,
} from "../src/engine/macos/cloudEvictor.ts";
import type { Runner } from "../src/engine/macos/guardProbes.ts";
import type { Outcome } from "../src/system/exec.ts";
import { lib } from "./support/constants.ts";
import { exited } from "./support/outcomes.ts";

const root = mkdtempSync(join(tmpdir(), "mac-cleanup-evictor-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const onedrive = lib("CloudStorage/OneDrive-Acme");
const icloud = lib("Mobile Documents/com~apple~CloudDocs");
const film = AbsolutePath.make(`${onedrive}/Team/film.mov`);
const deck = AbsolutePath.make(`${onedrive}/Team/deck.key`);
const photo = AbsolutePath.make(`${icloud}/Photos/a.jpg`);

const answer = (path: string, fields: Record<string, unknown>) =>
  JSON.stringify({ path, ubiquitous: true, ok: true, error: null, ...fields });

const nsError = (domain: string, code: number, underlying: [string, number] | null) => ({
  domain,
  code,
  message: "could not",
  underlying: underlying === null ? null : { domain: underlying[0], code: underlying[1] },
});

interface Script {
  // What evicting each file does: its blocks afterwards and the call's outcome.
  readonly files: Readonly<Record<string, { readonly after: number; readonly outcome: Outcome }>>;
  readonly compiler: boolean;
}

const toolchain = (compiler: boolean, argv: ReadonlyArray<string>): Outcome => {
  if (!compiler) return { _tag: "Exited", code: 1, stdout: "" };
  if (argv[1] === "swiftc") writeFileSync(argv[4] ?? "", "binary");
  return { _tag: "Exited", code: 0, stdout: argv[1] === "--find" ? "/x/swiftc" : "" };
};

const evictAs = (script: Script, blocks: Map<string, number>, path: string): Outcome => {
  const file = script.files[path];
  if (file === undefined) return { _tag: "Failed", message: "no such file" };
  blocks.set(path, file.after);
  return file.outcome;
};

// A machine that builds the helper by writing the -o file (when it has a
// compiler), answers each eviction as scripted, and records every call.
const scripted = (stateDir: string, script: Script, calls: Array<string>, source = "src") => {
  const blocks = new Map<string, number>(Object.keys(script.files).map((path) => [path, 64]));
  const run: Runner = (argv) =>
    Effect.sync((): Outcome => {
      calls.push(argv.join(" "));
      return argv[0] === "/usr/bin/xcrun"
        ? toolchain(script.compiler, argv)
        : evictAs(script, blocks, argv.at(-1) ?? "");
    });
  const machine: EvictorMachine = {
    stateDir,
    source,
    run,
    blocks: (path) => Effect.sync(() => blocks.get(path) ?? null),
  };
  return machine;
};

const evictWith = (machine: EvictorMachine, paths: ReadonlyArray<AbsolutePath>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const evictor = yield* makeEvictor(machine);
      return yield* evictor.evict(paths);
    }),
  );

describe("the helper's refusals", () => {
  test("changes not uploaded yet, in use, not a cloud file, anything else as said", () => {
    const refused = (error: ReturnType<typeof nsError>) =>
      refusalOf({ path: "/x", ubiquitous: true, ok: false, error });
    assert.equal(
      refused(nsError("NSCocoaErrorDomain", 512, ["NSFileProviderErrorDomain", -2008])),
      "changes not uploaded yet",
    );
    assert.equal(refused(nsError("NSCocoaErrorDomain", 255, ["NSPOSIXErrorDomain", 16])), "in use");
    assert.equal(
      refused(nsError("NSFileProviderErrorDomain", -2001, null)),
      "could not (NSFileProviderErrorDomain -2001)",
    );
    assert.equal(
      refusalOf({ path: "/x", ubiquitous: false, ok: false, error: null }),
      "not a cloud file",
    );
  });

  test("a timeout, a helper that could not run and an unreadable answer say so", () => {
    assert.equal(keptAfter({ _tag: "TimedOut" }), "the eviction timed out");
    assert.match(keptAfter({ _tag: "Failed", message: "x" }), /could not run/);
    assert.equal(keptAfter(exited("not json")), "the eviction helper's answer could not be read");
    assert.equal(keptAfter(exited(answer("/x", {}))), "still on this Mac after the eviction");
  });
});

describe("evicting", () => {
  test("freed bytes are what the file held before, measured gone; a kept file keeps no other", async () => {
    const calls: Array<string> = [];
    const unsynced = nsError("NSCocoaErrorDomain", 512, ["NSFileProviderErrorDomain", -2008]);
    const machine = scripted(
      mkdtempSync(join(root, "state-")),
      {
        compiler: true,
        files: {
          [film]: { after: 0, outcome: exited(answer(film, {})) },
          [deck]: {
            after: 64,
            outcome: exited(answer(deck, { ok: false, error: unsynced })),
          },
        },
      },
      calls,
    );
    assert.deepEqual(await evictWith(machine, [deck, film]), [
      { _tag: "Kept", path: deck, reason: "changes not uploaded yet" },
      { _tag: "Freed", path: film, bytes: 64 * 512 },
    ]);
  });

  test("a call that timed out but left the file without blocks freed it", async () => {
    const machine = scripted(
      mkdtempSync(join(root, "state-")),
      { compiler: true, files: { [film]: { after: 0, outcome: { _tag: "TimedOut" } } } },
      [],
    );
    assert.deepEqual(await evictWith(machine, [film]), [
      { _tag: "Freed", path: film, bytes: 64 * 512 },
    ]);
  });

  test("the helper is built once per source, into the state folder, named by its sha256", async () => {
    const stateDir = mkdtempSync(join(root, "state-"));
    const calls: Array<string> = [];
    const files = { [film]: { after: 0, outcome: exited(answer(film, {})) } };
    await evictWith(scripted(stateDir, { compiler: true, files }, calls), [film]);
    await evictWith(scripted(stateDir, { compiler: true, files }, calls), [film]);
    const builds = calls.filter((call) => call.includes(" swiftc "));
    assert.equal(builds.length, 1);
    const { binary, swift } = helperPaths(stateDir, "src");
    assert.ok(builds[0]?.endsWith(swift));
    assert.ok(calls.includes(`${binary} ${film}`));
    await evictWith(scripted(stateDir, { compiler: true, files }, calls, "changed"), [film]);
    assert.equal(calls.filter((call) => call.includes(" swiftc ")).length, 2);
  });

  test("without a compiler: not ready; iCloud Drive's files go with brctl, the others are kept", async () => {
    const calls: Array<string> = [];
    const machine = scripted(
      mkdtempSync(join(root, "state-")),
      {
        compiler: false,
        files: {
          [film]: { after: 64, outcome: exited("") },
          [photo]: { after: 0, outcome: exited("") },
        },
      },
      calls,
    );
    const readiness = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* makeEvictor(machine)).readiness;
      }),
    );
    assert.deepEqual(readiness, { _tag: "Unavailable", reason: NEEDS_TOOLS });
    const results = await evictWith(machine, [film, photo]);
    assert.deepEqual(results, [
      { _tag: "Kept", path: film, reason: `could not build the eviction helper (${NEEDS_TOOLS})` },
      { _tag: "Freed", path: photo, bytes: 64 * 512 },
    ]);
    assert.ok(calls.includes(`/usr/bin/brctl evict ${photo}`));
    assert.ok(!calls.some((call) => call.endsWith(film)));
  });
});
