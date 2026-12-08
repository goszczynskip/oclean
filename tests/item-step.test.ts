// Law I1 (owner report 2026-12-05, run 1 step 122): a step over items of their own (a metal cache
// per app, NotModifiedSince `each`) goes without the items that changed since it was planned (one
// in use, OpenCode's helper's), trashing the others, and says which it left out and why; only
// when every item changed is it skipped. A step whose paths are one thing (no `each`) stops at
// any change, as before; a step that is not the Trash's is never narrowed.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { AbsolutePath, EpochSeconds } from "../src/domain/primitives.ts";
import type { Guard } from "../src/engine/guard.ts";
import { decide } from "../src/engine/guard.ts";
import { evaluate } from "../src/engine/guardEval.ts";
import { narrowed } from "../src/run/step.ts";
import { withLeftOut } from "../src/run/drive.ts";
import type { DriverStepSpec } from "../src/engine/stepBridge.ts";
import { probes } from "./support/engine.ts";
import { HOME } from "./support/constants.ts";
import { resolveOwnership } from "../src/engine/ownership.ts";

const C = "/private/var/folders/xx/C";
const HELPER = AbsolutePath.make(`${C}/ai.opencode.desktop.helper/com.apple.metal`);
const ZEN = AbsolutePath.make(`${C}/app.zen-browser.zen/com.apple.metal`);
const DOCK = AbsolutePath.make(`${C}/com.apple.dock/com.apple.metal`);
const PLANNED = EpochSeconds.make(1_796_415_455);

const idle = (each: boolean): Guard => ({
  _tag: "NotModifiedSince",
  paths: [HELPER, ZEN, DOCK],
  since: PLANNED,
  ...(each ? { each: true } : {}),
});

// The machine: these paths changed after the step was planned.
const verdictOf = (guard: Guard, changed: ReadonlyArray<string>) =>
  Effect.runPromise(
    evaluate(guard, {
      map: resolveOwnership([], []),
      home: HOME,
      running: [],
      attended: false,
    }).pipe(
      Effect.map((probe) => decide([probe])),
      Effect.provide(
        Layer.mergeAll(
          probes({
            newestChange: (path) =>
              Effect.succeed(
                EpochSeconds.make(changed.includes(path) ? PLANNED + 60 : PLANNED - 60),
              ),
          }),
        ),
      ),
    ),
  );

const spec = (effect: DriverStepSpec["effect"]): DriverStepSpec =>
  ({
    _tag: "DriverAction",
    driver: "appleData",
    kind: "TrashItems",
    owner: { driver: "appleData", key: "userTemp", label: "Temporary files" },
    targets: [HELPER, ZEN, DOCK],
    effect,
    risk: "Low",
    regenerates: "Rebuilt",
    frees: { _tag: "Unknown" },
    guards: [idle(true)],
    facts: {},
    why: "w",
  }) as unknown as DriverStepSpec;

describe("law I1: items of their own go without the ones that changed", () => {
  test("OpenCode's helper's cache changed: the others go, it is left out, saying why", async () => {
    const verdict = await verdictOf(idle(true), [HELPER]);
    assert.deepEqual(verdict, {
      _tag: "Go",
      leftOut: [{ path: HELPER, reason: `${HELPER} changed since it was planned` }],
    });
    const going = narrowed(spec({ _tag: "Trash", paths: [HELPER, ZEN, DOCK] }), [
      { path: HELPER, reason: "changed" },
    ]);
    assert.deepEqual(going?.targets, [ZEN, DOCK]);
    assert.deepEqual(going?.effect, { _tag: "Trash", paths: [ZEN, DOCK] });
    const said = withLeftOut({ freed: null, note: null }, [{ path: HELPER, reason: "changed" }]);
    assert.equal(said.note, "1 left out: changed");
  });

  test("every item changed: the step is skipped", async () => {
    const verdict = await verdictOf(idle(true), [HELPER, ZEN, DOCK]);
    assert.equal(verdict._tag, "Stop");
  });

  test("paths that are one thing stop at any change; only the Trash's step is narrowed", async () => {
    assert.equal((await verdictOf(idle(false), [HELPER]))._tag, "Stop");
    const tool = spec({ _tag: "ToolCommand", argv: ["rm", "-rf", HELPER], cwd: null });
    assert.equal(narrowed(tool, [{ path: HELPER, reason: "changed" }]), null);
  });
});
