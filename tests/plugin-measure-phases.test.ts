// Measuring's phases as the stepper shows them: the CLI's list while none
// arrived, what each found and took, several running at once against what
// each took last time, a failed job's phases as they were, and the engine's
// survey as one phase or one per driver folded into one row.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { MeasureJobState, MeasureView, PhaseView } from "../plugin/src/rpc.ts";
import { expectedOf, phaseItems, STATIC_PHASES } from "../plugin/src/gui/disk/measurePhases.ts";
import { PHASE_LABELS, PHASES } from "../src/workflows/measurePhases.ts";

const view = (extra: Partial<MeasureView> = {}): MeasureView => ({
  snapshot: 1,
  takenAt: 1,
  durationSeconds: 1,
  expectedSeconds: 1,
  volume: null,
  categories: [],
  projects: [],
  measuredBytes: 0,
  reclaimableBytes: 0,
  lastPhases: [],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: { id: "mac", label: "Mac" },
  tools: [],
  ...extra,
});

const runningJob = (phases: ReadonlyArray<PhaseView>): MeasureJobState => ({
  _tag: "Running",
  startedAt: 0,
  expectedMs: 1,
  phases,
});

describe("measuring's phases", () => {
  test("before any phase arrives the stepper lists the CLI's phases, pending", () => {
    const items = phaseItems(runningJob([]), 0);
    assert.deepEqual(
      items.map((entry) => [entry.label, entry.state]),
      STATIC_PHASES.map((phase) => [phase.label, "Pending"]),
    );
    assert.deepEqual(
      STATIC_PHASES.map((phase) => phase.label),
      PHASES.map((id) => PHASE_LABELS[id]),
    );
  });

  test("a done phase says what it found and how long it took", () => {
    const items = phaseItems(
      runningJob([
        {
          id: "repos",
          label: "Projects",
          tool: null,
          state: { _tag: "Done", durationMs: 12_000, summary: "41 repos" },
        },
        {
          id: "docker",
          label: "Docker",
          tool: "docker",
          state: { _tag: "Skipped", reason: "off" },
        },
      ]),
      0,
    );
    assert.deepEqual(
      items.map((entry) => entry.detail),
      ["41 repos · 12 s", "off"],
    );
  });

  test("phases running at once each show their time against what they took last time", () => {
    const last = view({
      lastPhases: [
        { id: "volume", durationMs: 40_000 },
        { id: "survey", durationMs: 95_000 },
      ],
    });
    const items = phaseItems(
      runningJob([
        { id: "volume", label: "Disk", tool: null, state: { _tag: "Running", since: 50_000 } },
        { id: "apps", label: "Apps", tool: null, state: { _tag: "Running", since: 60_000 } },
        { id: "survey", label: "Owners", tool: null, state: { _tag: "Running", since: 0 } },
      ]),
      62_000,
      expectedOf(last),
    );
    assert.deepEqual(
      items.map((entry) => [entry.state, entry.detail]),
      [
        ["Running", "0:12 / ~0:40"],
        // Not timed before: only how long it has run.
        ["Running", "0:02"],
        ["Running", "1:02 / ~1:35"],
      ],
    );
    assert.equal(expectedOf(null).size, 0);
  });

  test("a failed job keeps its phases as they were", () => {
    const items = phaseItems(
      {
        _tag: "Failed",
        message: "boom",
        at: 1,
        phases: [
          { id: "survey", label: "Owners", tool: null, state: { _tag: "Failed", message: "x" } },
        ],
      },
      0,
    );
    assert.deepEqual(
      items.map((entry) => [entry.state, entry.detail]),
      [["Failed", "x"]],
    );
  });
});

const phase = (id: string, state: PhaseView["state"]): PhaseView => ({
  id,
  label: id,
  tool: null,
  state,
});

describe("the survey's phases", () => {
  test("one survey phase is one row", () => {
    const items = phaseItems(runningJob([phase("survey", { _tag: "Running", since: 0 })]), 1_000);
    assert.deepEqual(
      items.map((one) => [one.id, one.children.length]),
      [["survey", 0]],
    );
  });

  test("per-driver phases fold into one Owners row, in place, running while any runs", () => {
    const items = phaseItems(
      runningJob([
        phase("volume", { _tag: "Done", durationMs: 1, summary: null }),
        phase("survey:docker", { _tag: "Skipped", reason: "daemon not running" }),
        phase("survey/cloud", { _tag: "Running", since: 0 }),
        phase("repos", { _tag: "Pending" }),
      ]),
      1_000,
    );
    assert.deepEqual(
      items.map((one) => [one.id, one.state]),
      [
        ["volume", "Done"],
        ["survey", "Running"],
        ["repos", "Pending"],
      ],
    );
    assert.deepEqual(
      items[1]?.children.map((one) => one.id),
      ["survey:docker", "survey/cloud"],
    );
    assert.equal(items[1]?.detail, "1 of 2 drivers");
  });
});
