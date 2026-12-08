// What a measurement keeps of the owners' graphs: each owner's nodes
// (parents before children, whatever order the driver gave), its claims and
// actions at their nodes, the machine it measured (recorded once), and what
// is derived when read: each action's class, the tools the dependencies were
// made with, and what holds a node's path in another driver's graph.
import assert from "node:assert/strict";
import { test } from "vitest";
import { Effect } from "effect";
import { MachineId } from "../src/domain/machineIdentity.ts";
import type { Measurement } from "../src/domain/measure.ts";
import type { MeasuredOwner } from "../src/domain/measureOwner.ts";
import { itemActionOf, type OwnerAction } from "../src/domain/ownerAction.ts";
import { AbsolutePath, Bytes, EpochSeconds } from "../src/domain/primitives.ts";
import { ActionId, ActionKind, DriverId, NodeId, OwnerKey } from "../src/engine/ids.ts";
import { Store } from "../src/store/Store.ts";
import { platformUuidOf } from "../src/system/Machine.ts";
import { macOnly } from "./support/macOnly.ts";
import { inStore } from "./support/store.ts";

const path = (text: string) => AbsolutePath.make(text);
const id = (text: string) => NodeId.make(text);

const action = (fields: Partial<OwnerAction>): OwnerAction => ({
  id: ActionId.make("repos/app/RemoveDependencies"),
  kind: ActionKind.make("RemoveDependencies"),
  mode: "Default",
  alternativeOf: null,
  preselect: false,
  risk: "Low",
  regenerates: "Redownloaded",
  frees: Bytes.make(600),
  why: "",
  details: null,
  effect: "ToolCommand",
  hint: null,
  open: null,
  node: { id: id("deps"), whole: true },
  due: true,
  facts: {},
  act: null,
  ...fields,
});

const repoOwner = (key: string, due: boolean): MeasuredOwner => ({
  driver: DriverId.make("repos"),
  key: OwnerKey.make(key),
  label: key,
  category: "Repos",
  claims: [
    { path: path(key), facet: "Repo", bytes: Bytes.make(100), unreadable: false, node: id("wt") },
    {
      path: path(`${key}/node_modules`),
      facet: "Dependencies",
      bytes: Bytes.make(600),
      unreadable: false,
      node: id("deps"),
    },
  ],
  complete: true,
  reclaimableBytes: Bytes.make(0),
  potentialBytes: Bytes.make(0),
  actions: [
    action({ due }),
    action({
      id: ActionId.make(`repos/app/DeleteRemoteBranch#feat`),
      kind: ActionKind.make("DeleteRemoteBranch"),
      risk: "External",
      regenerates: "Lost",
      node: null,
      due: false,
    }),
  ],
  // Children first: the store writes parents first.
  nodes: [
    {
      id: id("deps"),
      parent: { _tag: "Node", id: id("wt") },
      label: "pnpm dependencies",
      facts: { _tag: "Dependencies", tool: "pnpm" },
    },
    {
      id: id("wt"),
      parent: { _tag: "Node", id: id("repo") },
      label: "main checkout",
      facts: { _tag: "Worktree", path: path(key), main: true, branch: "main", dirty: 0 },
    },
    { id: id("repo"), parent: null, label: key, facts: { _tag: "Repo" } },
  ],
});

// A session of another driver, hanging under the folder it ran in.
const sessions: MeasuredOwner = {
  ...repoOwner("/sessions", true),
  driver: DriverId.make("devToolData"),
  category: "DevToolData",
  claims: [],
  actions: [],
  nodes: [
    {
      id: id("s1"),
      parent: { _tag: "At", path: path("/a/src"), present: true },
      label: "session",
      facts: { _tag: "Part", kind: "Session" },
    },
    {
      id: id("s2"),
      parent: { _tag: "At", path: path("/gone"), present: false },
      label: "orphan",
      facts: { _tag: "Part", kind: "Session" },
    },
  ],
};

const MACHINE = { id: MachineId.make("mac:ABC"), label: "laptop" };

const measurement = (owners: ReadonlyArray<MeasuredOwner>): Measurement => ({
  configRevision: null,
  startedAt: EpochSeconds.make(1),
  takenAt: EpochSeconds.make(2),
  volume: null,
  entries: [],
  projects: [],
  phases: [],
  conflicts: [],
  skippedDrivers: [],
  skippedPlaces: [],
  machine: MACHINE,
  items: [],
  owners,
});

test("graphs, node links, the machine and tool usage come back from a measurement", async () => {
  const found = await inStore(
    Effect.gen(function* () {
      const store = yield* Store;
      yield* store.recordMeasurement(
        measurement([repoOwner("/a", true), repoOwner("/b", false), sessions]),
      );
      yield* store.recordMeasurement(measurement([repoOwner("/a", true)]));
      return {
        record: yield* store.latestMeasurement,
        items: yield* store.latestItems("Repos"),
      };
    }),
  );
  assert.deepEqual(found.record?.machine, MACHINE);
  assert.deepEqual(found.record?.tools, [{ tool: "pnpm", repos: 1, idle: 1 }]);
  assert.deepEqual(
    found.items?.nodes.map((one) => [one.owner, one.id, one.parent]),
    [
      ["repos//a", "repo", null],
      ["repos//a", "wt", { _tag: "Node", id: "repo" }],
      ["repos//a", "deps", { _tag: "Node", id: "wt" }],
    ],
  );
  assert.deepEqual(
    found.items?.claims.map((claim) => claim.node),
    ["deps", "wt"],
  );
  assert.deepEqual(
    found.items?.actions
      .toSorted((a, b) => a.kind.localeCompare(b.kind))
      .map((one) => [one.kind, one.node, one.due]),
    [
      ["DeleteRemoteBranch", null, false],
      ["RemoveDependencies", { id: "deps", whole: true }, true],
    ],
  );
});

test("an idle repository's tools count idly; a node under a path names what holds it", async () => {
  const found = await inStore(
    Effect.gen(function* () {
      const store = yield* Store;
      yield* store.recordMeasurement(
        measurement([repoOwner("/a", true), repoOwner("/b", false), sessions]),
      );
      return {
        record: yield* store.latestMeasurement,
        sessions: yield* store.latestItems("DevToolData"),
      };
    }),
  );
  assert.deepEqual(found.record?.tools, [{ tool: "pnpm", repos: 2, idle: 1 }]);
  assert.deepEqual(
    found.sessions?.nodes.map((one) => [one.id, one.holder]),
    [
      ["s1", { driver: "repos", key: "/a", node: "wt" }],
      ["s2", null],
    ],
  );
});

test("an action's class is derived as it is read, never stored", () => {
  assert.equal(itemActionOf(action({})).safety, "Safe");
  assert.equal(itemActionOf(action({ risk: "External" })).safety, "Destructive");
  assert.equal(
    itemActionOf(action({ regenerates: "Lost", effect: "Trash" })).safety,
    "Destructive",
  );
  assert.equal(
    itemActionOf(action({ regenerates: "Redownloaded", effect: "Trash" })).safety,
    "Safe",
  );
  // A remote branch is Safe when the facts it was planned on name a merged
  // pull request; the facts stay with the measurement, not with the client.
  const merged = { pr: { number: 42, url: "u", state: "Merged" } };
  const remote = { risk: "External", regenerates: "Lost", effect: "ToolCommand" } as const;
  const shown = itemActionOf(action({ ...remote, facts: merged }));
  assert.equal(shown.safety, "Safe");
  assert.equal("facts" in shown, false);
  assert.equal(itemActionOf(action({ ...remote, facts: null })).safety, "Destructive");
});

macOnly("plutil decodes the plist")(
  "the machine's id is its IOPlatformUUID, decoded from what ioreg prints",
  async () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><array><dict>
<key>IOPlatformUUID</key><string>11111111-2222-4333-8444-555555555555</string>
<key>IOPlatformSerialNumber</key><string>X</string>
</dict></array></plist>`;
    assert.equal(
      await Effect.runPromise(platformUuidOf(plist)),
      "11111111-2222-4333-8444-555555555555",
    );
    const wrong = plist.replace("11111111-2222-4333-8444-555555555555", "not-a-uuid");
    assert.ok((await Effect.runPromise(Effect.exit(platformUuidOf(wrong))))._tag === "Failure");
  },
);
