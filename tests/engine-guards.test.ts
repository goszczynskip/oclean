// Guards: the tri-state model (only Pass lets an action run; "could not
// tell" stops it like a failure), the pure judges, the protection list, and
// the shared evaluator over a GuardProbes test double.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect } from "effect";
import { AbsolutePath, BundleId, EpochSeconds } from "../src/domain/primitives.ts";
import { decide, fail, type Guard, pass, unknown } from "../src/engine/guard.ts";
import {
  evaluateAll,
  type GuardContext,
  type GuardProbesApi,
  idleProbe,
  processProbe,
} from "../src/engine/guardEval.ts";
import { DriverId, OwnerKey } from "../src/engine/ids.ts";
import { resolveOwnership } from "../src/engine/ownership.ts";
import { protectionReason } from "../src/engine/protection.ts";
import { at, HOME } from "./support/constants.ts";
import { probes } from "./support/engine.ts";

describe("decide", () => {
  test("every guard passing lets the action run", () => {
    assert.deepEqual(decide([pass, pass]), { _tag: "Go" });
    assert.deepEqual(decide([]), { _tag: "Go" });
  });

  test("an unknown stops the action like a failure, and says it did not know", () => {
    const verdict = decide([pass, unknown("lsof timed out"), fail("Slack is running")]);
    assert.deepEqual(verdict, {
      _tag: "Stop",
      reasons: ["could not tell: lsof timed out", "Slack is running"],
    });
  });
});

const line = (name: string, args: string) => ({
  pid: 42,
  name,
  args,
  launch: { _tag: "Started", by: "Terminal" } as const,
});

describe("processProbe", () => {
  const slack: Extract<Guard, { _tag: "ProcessNotRunning" }> = {
    _tag: "ProcessNotRunning",
    bundleIds: [BundleId.make("com.tinyspeck.slackmacgap")],
    names: ["Slack"],
    bundlePaths: [AbsolutePath.make("/Applications/Slack.app")],
  };
  test("an unreadable process table is unknown, never 'not running'", () => {
    assert.equal(processProbe(slack, null)._tag, "Unknown");
  });

  test("a match by name, by bundle path or by bundle id fails", () => {
    assert.equal(processProbe(slack, [line("Slack", "/x")])._tag, "Fail");
    const helper =
      "/Applications/Slack.app/Contents/Frameworks/Slack Helper.app/Contents/MacOS/Slack Helper";
    assert.equal(processProbe(slack, [line("Slack Helper", helper)])._tag, "Fail");
    assert.equal(processProbe(slack, [line("x", "--id=COM.TINYSPECK.SLACKMACGAP")])._tag, "Fail");
  });

  test("other processes pass", () => {
    assert.equal(
      processProbe(slack, [line("Finder", "/System/Library/CoreServices/Finder.app")])._tag,
      "Pass",
    );
  });
});

describe("idleProbe", () => {
  const since = EpochSeconds.make(1_000);
  test("changed after `since` fails; unchanged passes; unknown is unknown", () => {
    assert.equal(idleProbe(since, EpochSeconds.make(1_001), "/x")._tag, "Fail");
    assert.equal(idleProbe(since, EpochSeconds.make(1_000), "/x")._tag, "Pass");
    assert.equal(idleProbe(since, null, "/x")._tag, "Unknown");
  });
});

describe("protectionReason", () => {
  test("critical roots, the home folder and secrets are protected", () => {
    for (const path of [
      "/",
      "/System/Library/Caches",
      "/usr/lib",
      "/Applications",
      "/private/var/db/x",
    ]) {
      assert.notEqual(
        protectionReason(AbsolutePath.make(path), { home: HOME, running: [] }),
        null,
        path,
      );
    }
    assert.notEqual(protectionReason(HOME, { home: HOME, running: [] }), null);
    assert.notEqual(protectionReason(at(".ssh"), { home: HOME, running: [] }), null);
    assert.notEqual(
      protectionReason(at("Library/Group Containers/2BUA8C4S2C.com.1password"), {
        home: HOME,
        running: [],
      }),
      null,
    );
  });

  test("ordinary caches and allowed /private paths are not", () => {
    assert.equal(
      protectionReason(at("Library/Caches/com.tinyspeck.slackmacgap"), { home: HOME, running: [] }),
      null,
    );
    assert.equal(
      protectionReason(AbsolutePath.make("/usr/local/lib/x"), { home: HOME, running: [] }),
      null,
    );
    assert.equal(
      protectionReason(AbsolutePath.make("/private/var/folders/ab/cd/T/x"), {
        home: HOME,
        running: [],
      }),
      null,
    );
  });

  // The allowlist is a permission to delete (owner decision 2026-12-04: when
  // unsure, keep): a hidden folder under it is refused, as no entry spells its
  // dot; laws G2 and G5 in tests/oracles/pathPattern.oracle.test.ts.
  test("an allowed /private subtree does not open its hidden folders", () => {
    for (const path of [
      "/private/var/folders/ab/cd/T/.Trash",
      "/private/tmp/.cache/x",
      "/private/tmp/x/.y",
      "/private/var/db/.x",
    ]) {
      assert.match(
        protectionReason(AbsolutePath.make(path), { home: HOME, running: [] }) ?? "",
        /inside \/private/,
        path,
      );
    }
    assert.equal(
      protectionReason(AbsolutePath.make("/private/tmp/x/y"), { home: HOME, running: [] }),
      null,
    );
  });
});

describe("evaluateAll", () => {
  const drive = at("Library/CloudStorage/OneDrive-Acme");
  const context: GuardContext = {
    map: resolveOwnership(
      [
        {
          path: drive,
          owner: {
            driver: DriverId.make("cloud"),
            key: OwnerKey.make("oneDrive"),
            label: "OneDrive",
          },
          strength: "Exact",
          evidence: [{ _tag: "CloudRoot", provider: "OneDrive" }],
          facet: "Files",
          boundary: "Sealed",
        },
      ],
      [DriverId.make("cloud")],
    ),
    home: HOME,
    running: [],
    attended: false,
  };
  const run = (guards: ReadonlyArray<Guard>, overrides: Partial<GuardProbesApi> = {}) =>
    Effect.runPromise(evaluateAll(guards, context).pipe(Effect.provide(probes(overrides))));

  test("a symlink into a protected place is protected", async () => {
    const link = at("Library/Caches/innocent");
    const verdict = await run([{ _tag: "NotProtected", paths: [link] }], {
      realPath: () => Effect.succeed(AbsolutePath.make("/System/Library")),
    });
    assert.equal(verdict._tag, "Stop");
  });

  test("NotCloudFolder stops anything inside a Sealed claim", async () => {
    const verdict = await run([
      { _tag: "NotCloudFolder", paths: [AbsolutePath.make(`${drive}/a`)] },
    ]);
    assert.equal(verdict._tag, "Stop");
  });

  test("OwnerAbsent stops when the inventory could not tell", async () => {
    const guard: Guard = {
      _tag: "OwnerAbsent",
      bundleIds: [BundleId.make("com.vendor.gone")],
      teamIds: [],
      groups: [],
    };
    assert.equal((await run([guard]))._tag, "Go");
    assert.equal((await run([guard], { installed: () => Effect.succeed(null) }))._tag, "Stop");
  });

  test("AdminRequired never runs unattended", async () => {
    assert.equal((await run([{ _tag: "AdminRequired", reason: "an App Store app" }]))._tag, "Stop");
  });
});
