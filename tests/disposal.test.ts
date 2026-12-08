// Trash or delete (owner decision 2026-12-05): what comes back by itself (caches, build output,
// logs: rebuilt or downloaded again) is deleted outright; the owner's own things (a repository even
// once archived, an app and its leftovers, a download) and whatever would be lost go to the Trash;
// after a run, what it put in the Trash may be emptied from it, those items only, confirmed.
// T1: over every driver and every kind it declares, a Trash effect deletes exactly when what it
//     removes comes back by itself and is not the owner's own.
// T2: the owner's own kinds the manifest names are kinds their drivers declare, and the owner's
//     words are among them (repositories, apps, leftovers, downloads).
// T3: a run's steps record where the Trash put what they moved; emptying the run's items deletes
//     those and nothing else in the Trash, and is refused unconfirmed.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Exit } from "effect";
import { AbsolutePath, MeasureSnapshotId } from "../src/domain/primitives.ts";
import type { ActionProposal, Regenerates } from "../src/engine/action.ts";
import { Drivers } from "../src/engine/registry.ts";
import type { Driver } from "../src/engine/driver.ts";
import { ownersDataOf } from "../src/engine/drivers/manifest.ts";
import { ActionId, ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { applyFromMeasure } from "../src/workflows/fromMeasure.ts";
import { emptyRunTrash } from "../src/workflows/emptyTrash.ts";
import { measure } from "../src/workflows/measure.ts";
import { viewRun } from "../src/workflows/views.ts";
import { fakeDriver } from "./support/drivers.ts";
import { HOME, measured } from "./support/constants.ts";
import { makeWorld } from "./support/world.ts";
import { machine } from "./support/engineWorld.ts";

const PATH = AbsolutePath.make(`${HOME}/Library/Caches/thing`);
const REGENERATES: ReadonlyArray<Regenerates> = ["Rebuilt", "Redownloaded", "Lost", "Unknown"];

const drivers = Effect.runSync(
  Effect.gen(function* () {
    return (yield* Drivers).all;
  }).pipe(Effect.provide(Drivers.forPlatform("darwin"))),
);

const actionOf = (driver: string, kind: string, regenerates: Regenerates): ActionProposal => ({
  id: ActionId.make(`${driver}/k/${kind}/${PATH}`),
  owner: { driver: DriverId.make(driver), key: OwnerKey.make("k"), label: "k" },
  kind: ActionKind.make(kind),
  targets: [PATH],
  effect: { _tag: "Trash", paths: [PATH] },
  risk: "Low",
  regenerates,
  frees: { _tag: "Unknown" },
  facts: {},
  guards: [],
  consent: "Required",
  why: "w",
});

type Went = "Delete" | "Trash" | "other";

// Where one Trash effect went: deleted, to the Trash, or neither (its driver runs it another way).
const whereItWent = async (driver: Driver, action: ActionProposal): Promise<Went> => {
  const trashed: Array<AbsolutePath> = [];
  const removed: Array<AbsolutePath> = [];
  const host = { trashed, removed, folders: { [`${HOME}/Library/Caches`]: ["thing"] } };
  const exit = await Effect.runPromiseExit(
    driver.execute(action).pipe(Effect.provide(machine({ host }))),
  );
  if (Exit.isFailure(exit)) return "other";
  return removed.length > 0 ? "Delete" : trashed.length > 0 ? "Trash" : "other";
};

// What the owner decided for one kind of one driver.
const owedOf = (driver: string, kind: string, regenerates: Regenerates): Went => {
  const own = ownersDataOf(driver).includes(kind);
  const comesBack = regenerates === "Rebuilt" || regenerates === "Redownloaded";
  return !own && comesBack ? "Delete" : "Trash";
};

// Every way one kind went that is not what the owner decided.
const wrongFor = async (driver: Driver, kind: string) => {
  const went = await Promise.all(
    REGENERATES.map((regenerates) => whereItWent(driver, actionOf(driver.id, kind, regenerates))),
  );
  return REGENERATES.flatMap((regenerates, at) => {
    const one = went[at] ?? "other";
    return one === "other" || one === owedOf(driver.id, kind, regenerates)
      ? []
      : [`${driver.id} ${kind} ${regenerates}: ${one}`];
  });
};

// Every kind every driver declares, with its driver.
const kinds = drivers.flatMap((driver) =>
  [...driver.actions.keys()].map((kind) => ({ driver, kind })),
);

const find = (id: string) => drivers.find((one) => one.id === id) ?? assert.fail(id);

describe("law T1: a Trash effect deletes what comes back by itself, else trashes", () => {
  test("for every driver and every kind it declares", async () => {
    const wrong = await Promise.all(kinds.map((one) => wrongFor(one.driver, one.kind)));
    assert.deepEqual(wrong.flat(), []);
  });

  test("caches are deleted; a download, even one its maker offers again, goes to the Trash", async () => {
    const cache = actionOf("appleData", "TrashContents", "Rebuilt");
    assert.equal(await whereItWent(find("appleData"), cache), "Delete");
    const installer = actionOf("downloads", "TrashUsedInstaller", "Redownloaded");
    assert.equal(await whereItWent(find("downloads"), installer), "Trash");
  });
});

// The owner's kinds the manifest names for a driver that the driver does not declare.
const straysOf = (driver: Driver) =>
  ownersDataOf(driver.id)
    .filter((kind) => !driver.actions.has(ActionKind.make(kind)))
    .map((kind) => `${driver.id} ${kind}`);

describe("law T2: the owner's own things are named by kinds their drivers declare", () => {
  test("every kind the manifest names as the owner's is its driver's, and the owner's words are there", () => {
    const strays = drivers.flatMap((driver) => straysOf(driver));
    assert.deepEqual(strays, []);
    for (const [driver, kind] of [
      ["repos", "TrashOriginal"],
      ["repos", "TrashRepo"],
      ["appFootprint", "Uninstall"],
      ["appFootprint", "RemoveLeftovers"],
      ["downloads", "TrashUsedInstaller"],
      ["downloads", "TrashIdleDownload"],
    ] as const) {
      assert.ok(ownersDataOf(driver).includes(kind), `${driver} ${kind}`);
    }
  });
});

describe("law T3: what a run put in the Trash, and only that, may be emptied from it", () => {
  test("recorded where it went; emptied confirmed, the rest of the Trash untouched", async () => {
    const env = await makeWorld();
    env.world.file = { ...env.world.file, sources: { caches: true } };
    env.world.engine.drivers = [
      fakeDriver("devToolData", [{ path: PATH, key: "thing" }], { deeper: true }),
    ];
    env.world.engine.sizes.set(PATH, measured(5_000));
    const trashed: Array<AbsolutePath> = [];
    const removed: Array<AbsolutePath> = [];
    env.world.engine.host = {
      home: HOME,
      trashed,
      removed,
      folders: { [`${HOME}/.Trash`]: ["thing", "precious.pdf"] },
    };
    const view = await env.run(measure);
    const run = await env.run(
      applyFromMeasure({
        snapshot: MeasureSnapshotId.make(view.snapshot),
        // The Deeper way removes it for good: the owner's choice, to the Trash.
        select: [`devToolData/thing/Remove/${PATH}`],
        confirmDestructive: [`devToolData/thing/Remove/${PATH}`],
        discardChanges: false,
        hold: false,
      }),
    );
    assert.deepEqual(trashed, [PATH]);
    const after = await env.run(viewRun(run.run.id));
    assert.equal(after.inTrash.items, 1);
    const refused = await env.run(Effect.exit(emptyRunTrash(run.run.id, false)));
    assert.ok(Exit.isFailure(refused), "unconfirmed, nothing is emptied");
    assert.deepEqual(removed, []);
    const emptied = await env.run(emptyRunTrash(run.run.id, true));
    assert.deepEqual(emptied, { emptied: 1, gone: 0, kept: [] });
    assert.deepEqual(removed, [`${HOME}/.Trash/thing`]);
    assert.equal((await env.run(viewRun(run.run.id))).inTrash.items, 0);
    await env.dispose();
  });
});
