// Measuring the disk: each byte in one category, what planned steps would
// free counted against their project, sources that cannot measure say so,
// and a measurement comes back from the store as it was recorded.
import { engineCategories } from "../src/engine/categories.ts";
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Exit, Schema } from "effect";
import {
  type Measurement,
  type MeasurementRecord,
  type MeasureView,
  measureView,
  ownBytes,
} from "../src/domain/measure.ts";
import { MachineId } from "../src/domain/machineIdentity.ts";
import { AbsolutePath, Bytes, EpochSeconds, MeasureSnapshotId } from "../src/domain/primitives.ts";
import { stepCategories } from "../src/domain/step.ts";
import { ownerItems } from "../src/domain/measureOwner.ts";
import { ActionId, ActionKind, DriverId, OwnerKey } from "../src/engine/ids.ts";
import { Store } from "../src/store/Store.ts";
import { latestMeasure, measure } from "../src/workflows/measure.ts";
import { MeasureJson } from "../src/contract/measure.ts";
import { makeWorld, START, WORKSPACE } from "./support/world.ts";
import { inStore } from "./support/store.ts";
import { overTheWire } from "./support/wire.ts";

const at = (path: string) => AbsolutePath.make(path);

const orbStack = {
  path: at("/Users/me/OrbStack"),
  reason: "is a VM share (OrbStack, nfs): no driver works there",
};

const fields: Omit<MeasurementRecord, "id" | "tools"> = {
  recentDurations: [75],
  startedAt: EpochSeconds.make(START - 75),
  takenAt: EpochSeconds.make(START),
  volume: {
    totalBytes: Bytes.make(1000),
    availableBytes: Bytes.make(100),
    purgeableBytes: Bytes.make(20),
  },
  entries: [
    {
      category: "Repos",
      project: at(`${WORKSPACE}/a`),
      bytes: Bytes.make(50),
      reclaimableBytes: Bytes.make(20),
      potentialBytes: Bytes.make(0),
      status: "Complete",
      note: null,
    },
    {
      category: "Docker",
      project: null,
      bytes: Bytes.make(0),
      reclaimableBytes: Bytes.make(0),
      potentialBytes: Bytes.make(0),
      status: "Unavailable",
      note: "docker: not installed",
    },
  ],
  projects: [
    { path: at(`${WORKSPACE}/a`), worktrees: 2, mergedPrs: 1, lastActivity: EpochSeconds.make(5) },
  ],
  phases: [{ id: "survey", durationMs: 4_000, status: "Done" }],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: { id: MachineId.make("mac:test"), label: "Test Mac" },
};
const recorded: MeasurementRecord = { id: MeasureSnapshotId.make(1), ...fields, tools: [] };
const sample: Measurement = { ...fields, items: [], owners: [], configRevision: null };

const category = (view: MeasureView) => (name: string) =>
  view.categories.find((entry) => entry.category === name);

describe("measurement store", () => {
  test("a measurement comes back as recorded; the newest one wins", async () => {
    const [none, first, second] = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        const before = yield* store.latestMeasurement;
        yield* store.recordMeasurement(sample);
        const one = yield* store.latestMeasurement;
        yield* store.recordMeasurement({
          ...sample,
          volume: null,
          entries: [],
          projects: [],
          phases: [],
        });
        return [before, one, yield* store.latestMeasurement] as const;
      }),
    );
    assert.equal(none, null);
    assert.deepEqual(first, recorded);
    assert.deepEqual(second, {
      id: 2,
      startedAt: START - 75,
      takenAt: START,
      volume: null,
      entries: [],
      projects: [],
      phases: [],
      conflicts: [],
      skippedDrivers: [],
      skippedPlaces: [],
      machine: fields.machine,
      tools: [],
      recentDurations: [75, 75],
    });
  });

  test("the newest measurements' durations come back, the newest first, at most five", async () => {
    const durations = [30, 40, 50, 60, 70, 80, 90];
    const recentDurations = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        for (const seconds of durations) {
          yield* store.recordMeasurement({
            ...sample,
            startedAt: EpochSeconds.make(START - seconds),
          });
        }
        return (yield* store.latestMeasurement)?.recentDurations;
      }),
    );
    assert.deepEqual(recentDurations, [90, 80, 70, 60, 50]);
  });

  test("owners, their claims, contested paths and skipped drivers come back", async () => {
    const owner = {
      driver: DriverId.make("packageManagers"),
      key: OwnerKey.make("pnpm"),
      label: "pnpm store",
      category: "Packages" as const,
      claims: [
        {
          path: at("/Users/test/Library/pnpm/store/v10"),
          facet: "current",
          bytes: Bytes.make(40),
          unreadable: false,
          node: null,
        },
        {
          path: at("/Users/test/Library/pnpm/store/v3"),
          facet: "old",
          bytes: Bytes.make(10),
          unreadable: true,
          node: null,
        },
      ],
      complete: false,
      reclaimableBytes: Bytes.make(10),
      potentialBytes: Bytes.make(0),
      actions: [
        {
          id: ActionId.make("packageManagers/pnpm/StorePrune"),
          kind: ActionKind.make("StorePrune"),
          mode: "Default" as const,
          alternativeOf: null,
          preselect: true,
          risk: "Low" as const,
          regenerates: "Redownloaded" as const,
          frees: null,
          why: "pnpm store prune",
          details: null,
          effect: "ToolCommand" as const,
          hint: null,
          open: null,
          node: null,
          due: true,
          facts: null,
          act: null,
        },
        {
          id: ActionId.make("packageManagers/pnpm/Notice"),
          kind: ActionKind.make("Notice"),
          mode: "Default" as const,
          alternativeOf: null,
          preselect: false,
          risk: "Low" as const,
          regenerates: "Unknown" as const,
          frees: null,
          why: "an old store",
          details: null,
          effect: "ReportOnly" as const,
          hint: "an old store",
          open: "/Users/test/Library/pnpm",
          node: null,
          due: false,
          facts: null,
          act: null,
        },
      ],
      nodes: [],
    };
    const conflict = {
      path: at("/Users/test/Library/Caches/Homebrew"),
      bytes: Bytes.make(7),
      decided: null,
      candidates: [
        {
          driver: DriverId.make("homebrew"),
          key: OwnerKey.make("cache"),
          label: "Homebrew downloads",
          actions: [
            {
              kind: ActionKind.make("Cleanup"),
              risk: "Low" as const,
              frees: null,
              why: "brew cleanup",
            },
          ],
        },
        { driver: DriverId.make("appFootprint"), key: OwnerKey.make("x"), label: "X", actions: [] },
      ],
    };
    const [record, items] = await inStore(
      Effect.gen(function* () {
        const store = yield* Store;
        yield* store.recordMeasurement({
          ...sample,
          owners: [owner],
          items: ownerItems([owner]),
          conflicts: [conflict],
          skippedDrivers: [
            {
              driver: "docker",
              reason: "docker: not installed",
              label: "Containers",
              installed: false,
            },
          ],
          skippedPlaces: [orbStack],
        });
        return [yield* store.latestMeasurement, yield* store.latestItems("Packages")] as const;
      }),
    );
    // What the owner's driver offered comes back with its items.
    assert.deepEqual(
      items?.actions.toSorted((a, b) => a.id.localeCompare(b.id)),
      owner.actions
        .map((action) => Object.assign({ owner: "packageManagers/pnpm" }, action))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
    );
    assert.deepEqual(record?.conflicts, [conflict]);
    assert.deepEqual(record?.skippedDrivers, [
      { driver: "docker", reason: "docker: not installed", label: "Containers", installed: false },
    ]);
    // A place no walk went into comes back as it was recorded, and shows in the view.
    assert.deepEqual(record?.skippedPlaces, [orbStack]);
    assert.deepEqual(record === null ? null : measureView(record).skippedPlaces, [orbStack]);
    assert.deepEqual(
      items?.items.map((item) => [item.key, item.bytes, item.detail]),
      [["packageManagers/pnpm", 50, "current · old"]],
    );
    assert.deepEqual(
      items?.claims.map((claim) => [claim.owner, claim.facet, claim.bytes, claim.unreadable]),
      [
        ["packageManagers/pnpm", "current", 40, false],
        ["packageManagers/pnpm", "old", 10, true],
      ],
    );
  });

  test("the database refuses an entry that frees more than it holds", async () => {
    const exit = await inStore(
      Effect.exit(
        Effect.flatMap(Store, (store) =>
          store.recordMeasurement({
            ...sample,
            entries: [{ ...sample.entries[0]!, reclaimableBytes: Bytes.make(51) }],
          }),
        ),
      ),
    );
    assert.ok(Exit.isFailure(exit));
  });
});

describe("measure view", () => {
  test("the engine's categories are listed, found or not; an older one only when measured", () => {
    const view = measureView({
      id: MeasureSnapshotId.make(1),
      ...sample,
      tools: [],
      recentDurations: [75],
    });
    const of = category(view);
    assert.deepEqual(
      view.categories.map((entry) => entry.category),
      stepCategories.filter((name) => engineCategories.has(name)),
    );
    for (const retired of ["Worktrees", "Artifacts", "Simulators", "Archives", "Caches"]) {
      assert.equal(of(retired), undefined, retired);
    }
    const older = measureView({
      id: MeasureSnapshotId.make(1),
      ...sample,
      tools: [],
      recentDurations: [75],
      entries: [...sample.entries, { ...sample.entries[0]!, category: "Worktrees", project: null }],
    });
    assert.equal(category(older)("Worktrees")?.bytes, 50);
    assert.deepEqual(of("Repos"), {
      category: "Repos",
      bytes: 50,
      reclaimableBytes: 20,
      potential: null,
      status: "Complete",
      notes: [],
    });
    // Measured, nothing found: empty, not unavailable.
    assert.equal(of("Cloud")?.status, "Complete");
    assert.equal(of("Cloud")?.bytes, 0);
    assert.deepEqual(of("Apps")?.notes, []);
    assert.equal(of("Docker")?.status, "Unavailable");
    assert.equal(view.measuredBytes, 50);
    assert.deepEqual(view.projects[0]?.name, "a");
    assert.deepEqual(view.lastPhases, [{ id: "survey", durationMs: 4_000 }]);
  });

  test("how long measuring took is derived from its start and end", () => {
    const id = MeasureSnapshotId.make(1);
    assert.equal(
      measureView({ id, ...sample, tools: [], recentDurations: [75] }).durationSeconds,
      75,
    );
  });

  test("own bytes leave out rebuildable directories and nested folders", () => {
    const own = ownBytes([
      { path: at("/w/a"), gross: 10_000, artifacts: 1_000 },
      { path: at("/w/a/inner"), gross: 3_000, artifacts: 0 },
      { path: at("/w/a/inner/deep"), gross: 500, artifacts: 0 },
    ]);
    assert.deepEqual([...own.values()], [6_000, 2_500, 500]);
  });
});

describe("measure", () => {
  test("repositories, worktrees and their artifacts add up to what is on disk", async () => {
    const env = await makeWorld();
    const main = `${WORKSPACE}/main`;
    env.world.add(main, 120, START, {
      bytes: 10_000,
      artifacts: [`${main}/node_modules`, `${main}/dist`],
    });
    env.world.add(`${WORKSPACE}/main-wt`, 45, START, { main, branch: "feat", bytes: 4_000 });
    const view = await env.run(measure);
    const of = category(view);
    assert.deepEqual(view.volume, {
      totalBytes: 1_000_000_000,
      freeBytes: 250_000_000,
      availableBytes: 250_000_000,
      usedBytes: 750_000_000,
      purgeableBytes: 0,
    });
    // The project is one owner (the repos driver's): its folders, worktree
    // and build products once each.
    assert.equal(of("Repos")?.bytes, 14_000);
    // What the planned steps free: the artifacts and the idle worktree; a
    // repository with linked worktrees is not archived.
    assert.equal(of("Repos")?.reclaimableBytes, 6_000);
    assert.deepEqual(
      view.projects.map((project) => [project.path, project.bytes, project.worktrees]),
      [[main, 14_000, 1]],
    );
    await env.dispose();
  });

  test("without the volume, the disk is unknown and System is not derived", async () => {
    const env = await makeWorld();
    env.world.tools.volume = null;
    const view = await env.run(measure);
    assert.equal(view.volume, null);
    await env.dispose();
  });

  test("the phases are announced first, in order, then each starts and finishes", async () => {
    const env = await makeWorld();
    const view = await env.run(measure);
    const [plan, ...rest] = env.world.progress;
    assert.deepEqual(plan, {
      _tag: "Plan",
      phases: [
        { id: "volume", label: "Disk", tool: null, skipped: null },
        { id: "survey", label: "Owners", tool: null, skipped: null },
      ],
    });
    const of = (id: string) => rest.filter((event) => event._tag !== "Plan" && event.id === id);
    for (const id of ["volume", "survey"]) {
      assert.deepEqual(
        of(id).map((event) => event._tag),
        ["Started", "Finished"],
        `${id} starts, then finishes`,
      );
    }
    const finished = rest.flatMap((event) => (event._tag === "Finished" ? [event] : []));
    assert.equal(finished.find((event) => event.id === "volume")?.summary, "250.0 MB available");
    assert.equal(view.durationSeconds, 0);
    assert.deepEqual(view.lastPhases.map((phase) => phase.id).toSorted(), ["survey", "volume"]);
    await env.dispose();
  });

  test("the stored measurement is read back without measuring, and the plugin decodes it", async () => {
    const env = await makeWorld();
    assert.equal(await env.run(latestMeasure), null);
    env.world.add(`${WORKSPACE}/old`, 120, START);
    const measured = await env.run(measure);
    env.world.add(`${WORKSPACE}/new`, 120, START);
    const stored = await env.run(latestMeasure);
    assert.deepEqual(stored, measured);
    const decoded = Schema.decodeUnknownSync(MeasureJson)(overTheWire(stored));
    assert.equal(decoded?.projects.length, 1);
    await env.dispose();
  });
});
