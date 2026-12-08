// The containers driver against recorded listings of every engine: Docker
// Desktop, OrbStack, Colima, Lima and Podman are instances of their own, each
// with its data claimed; a remote context is not; a running instance is pruned
// with its engine's own command through its own context or connection; a
// stopped one gets a note to start it, and, as the deeper choice never
// chosen for the owner, its VM deleted with its engine's command where there
// is one; volumes are only reported; and verify stops what changed.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect } from "effect";
import { AbsolutePath } from "../src/domain/primitives.ts";
import type { ActionProposal } from "../src/engine/action.ts";
import { modeOf } from "../src/engine/modes.ts";
import { dockerDriver } from "../src/engine/drivers/docker/driver.ts";
import { residualDriver } from "../src/engine/drivers/residual/driver.ts";
import { dockerRules } from "../src/engine/rules/docker.ts";
import { at, HOME, lib } from "./support/constants.ts";
import { checkGuards, machine, type Sizes, surveyOf, verifyOn } from "./support/engineWorld.ts";
import { guardCoverage } from "./support/guardStops.ts";
import { fixture } from "./support/fixtures.ts";

const DESKTOP = lib("Containers/com.docker.docker");
const ORBSTACK = lib("Group Containers/HUAQ24HBR6.dev.orbstack");
const COLIMA = at(".colima");
const LIMA = at(".lima");
const PODMAN = at(".local/share/containers/podman");
const PODMAN_DISK = AbsolutePath.make(`${PODMAN}/machine/applehv/podman-machine-default-arm64.raw`);

const df = (context: string) => ({
  [`docker --context ${context} system df --format json`]: fixture("docker/system-df.jsonl"),
  [`docker --context ${context} system df -v --format json`]: fixture("docker/system-df-v.json"),
});

const INFO = "docker --context desktop-linux info --format {{json .}}";

const answers = (extra: Record<string, string> = {}) => ({
  "docker context ls --format json": fixture("containers/docker-contexts.jsonl"),
  [INFO]: fixture("docker/info.json"),
  ...df("desktop-linux"),
  ...df("colima"),
  ...df("lima-dev"),
  "colima list --json": fixture("containers/colima-list.jsonl"),
  "limactl list --json": fixture("containers/limactl-list.jsonl"),
  "podman machine list --format json": fixture("containers/podman-machines.json"),
  "podman system connection list --format json": fixture("containers/podman-connections.json"),
  ...extra,
});

const folders = {
  [lib("Containers")]: ["com.docker.docker"],
  [lib("Group Containers")]: ["HUAQ24HBR6.dev.orbstack", "group.com.docker"],
  [COLIMA]: ["default", "old", "_lima"],
  [`${COLIMA}/_lima`]: ["colima", "colima-old", "_disks"],
  [`${COLIMA}/_lima/_disks`]: ["colima-old"],
  [LIMA]: ["dev", "k8s", "_config"],
  [PODMAN]: ["machine"],
  [`${PODMAN}/machine`]: ["applehv"],
  [`${PODMAN}/machine/applehv`]: ["podman-machine-default-arm64.raw", "other-arm64.raw"],
  [at(".docker")]: ["buildx", "config.json"],
  [at(".docker/buildx")]: ["cache"],
  [at(".docker/buildx/cache")]: ["blobs"],
};

const sizes: Sizes = {
  [HOME]: 200_000_000_000,
  [DESKTOP]: 50_000_000_000,
  [ORBSTACK]: 5_000_000_000,
  [COLIMA]: 30_000_000_000,
  [`${COLIMA}/old`]: 1_000,
  [`${COLIMA}/_lima/colima-old`]: 9_000_000_000,
  [`${COLIMA}/_lima/_disks/colima-old`]: 11_000_000_000,
  [`${LIMA}/k8s`]: 7_000_000_000,
  [PODMAN_DISK]: 12_000_000_000,
};

const world = (extra: Record<string, string> = {}) => ({
  host: { answers: answers(extra), folders },
  sizes,
});

const machineWith = (extra: Record<string, string> = {}) => ({
  drivers: [dockerDriver, residualDriver],
  rules: dockerRules,
  ...world(extra),
});

const run = (extra: Record<string, string> = {}) => surveyOf(machineWith(extra));

type Found = Awaited<ReturnType<typeof run>>;

const of = (found: Found, key: string, kind?: string) =>
  found.proposals.filter(
    (one) => one.owner.key === key && (kind === undefined || one.kind === kind),
  );

const argvOf = (one: ActionProposal | undefined) =>
  one?.effect._tag === "ToolCommand" ? one.effect.argv : [];

const factsOf = (one: ActionProposal | undefined) =>
  (one?.facts ?? {}) as Readonly<Record<string, unknown>>;

describe("availability", () => {
  test("no engine's CLI at all: unavailable", async () => {
    const found = await surveyOf({
      drivers: [dockerDriver],
      rules: dockerRules,
      host: { folders },
      sizes,
    });
    assert.match(found.skipped[0]?.reason ?? "", /no container engine is installed/);
  });

  test("Docker Desktop not running: still claimed, with a note to start it, and nothing pruned", async () => {
    const found = await run({ [INFO]: fixture("docker/info-daemon-down.json") });
    assert.equal(found.map.claims.get(DESKTOP)?.facet, "Stopped");
    const desktop = of(found, "dockerDesktop");
    assert.ok(desktop.every((one) => one.effect._tag === "ReportOnly"));
    assert.match(
      desktop.find((one) => one.kind === "EngineNotice")?.why ?? "",
      /start it to prune/,
    );
  });
});

describe("engines and instances", () => {
  test("each instance owns its data; each VM engine its shared folder; remote contexts none", async () => {
    const found = await run();
    const owners = new Set<string>([...found.map.claims.values()].map((claim) => claim.owner.key));
    for (const key of [
      "dockerDesktop",
      "orbstack",
      "colima",
      "colima:default",
      "colima:old",
      "lima",
      "lima:dev",
      "lima:k8s",
      "podman",
      "podman:podman-machine-default",
    ]) {
      assert.ok(owners.has(key), key);
    }
    assert.ok(![...owners].some((key) => key.includes("build-server") || key === "daemon"));
    assert.equal(found.map.claims.get(PODMAN_DISK)?.owner.key, "podman:podman-machine-default");
    assert.equal(
      found.map.claims.get(AbsolutePath.make(`${PODMAN}/machine/applehv/other-arm64.raw`)),
      undefined,
    );
    assert.deepEqual(found.map.conflicts, []);
  });

  test("each running instance is pruned through its own context", async () => {
    const found = await run();
    for (const [key, context] of [
      ["dockerDesktop", "desktop-linux"],
      ["colima:default", "colima"],
      ["lima:dev", "lima-dev"],
    ] as const) {
      const prunes = of(found, key).filter((one) => one.kind.startsWith("Prune"));
      assert.equal(prunes.length, 3, key);
      assert.ok(
        prunes.every((one) => argvOf(one).slice(0, 3).join(" ") === `docker --context ${context}`),
      );
      assert.ok(prunes.every((one) => modeOf(one) === "Default"));
    }
    assert.deepEqual(argvOf(of(found, "dockerDesktop", "PruneUnusedImages")[0]), [
      "docker",
      "--context",
      "desktop-linux",
      "image",
      "prune",
      "-a",
      "-f",
      "--filter",
      "until=720h",
    ]);
  });

  test("volumes are reported, never an action", async () => {
    const found = await run();
    assert.ok(
      found.proposals
        .filter((one) => one.kind === "Volumes")
        .every((one) => one.effect._tag === "ReportOnly"),
    );
    const words = new Set(found.proposals.flatMap((one) => argvOf(one)));
    assert.ok(!words.has("volume") && !words.has("system") && !words.has("--volumes"));
  });
});

describe("stopped instances: the default and the deeper choice", () => {
  test("a stopped Colima profile: a note to start it, and its VM's deletion as the deeper choice", async () => {
    const found = await run();
    const [note] = of(found, "colima:old", "EngineNotice");
    const [deletion] = of(found, "colima:old", "DeleteInstance");
    assert.equal(note?.effect._tag, "ReportOnly");
    assert.deepEqual(argvOf(deletion), ["colima", "delete", "--data", "--force", "old"]);
    assert.deepEqual(deletion?.targets, [
      `${COLIMA}/old`,
      `${COLIMA}/_lima/colima-old`,
      `${COLIMA}/_lima/_disks/colima-old`,
    ]);
    assert.deepEqual(deletion?.frees, { _tag: "Known", bytes: 20_000_001_000 });
    assert.equal(deletion?.risk, "High");
    assert.equal(deletion?.regenerates, "Lost");
    assert.equal(modeOf(deletion), "Deeper");
    assert.equal(deletion?.alternativeOf, note?.id);
    assert.match(deletion?.why ?? "", /every container, image and volume inside it is lost/);
  });

  // B4 (owner decision 2026-12-04): deleting the VM sits whole on the
  // instance's top node, so it takes what is placed at no node with it and is
  // chosen only by its own segment, never as a row.
  test("a deletion sits whole on the stopped instance, its one node", async () => {
    const found = await run();
    const [deletion] = of(found, "colima:old", "DeleteInstance");
    assert.deepEqual(deletion?.node, { id: "instance", whole: true });
    const graph = found.graphs.find((one) => one.owner.key === deletion?.owner.key);
    assert.deepEqual(
      graph?.nodes.map((one) => [one.id, one.parent]),
      [["instance", null]],
    );
    const [note] = of(found, "colima:old", "EngineNotice");
    assert.equal(note?.node ?? null, null);
  });

  test("Lima and Podman: deleted with their own commands, Podman with when it last ran", async () => {
    const found = await run();
    assert.deepEqual(argvOf(of(found, "lima:k8s", "DeleteInstance")[0]), [
      "limactl",
      "delete",
      "k8s",
    ]);
    const [vm] = of(found, "podman:podman-machine-default", "DeleteInstance");
    assert.deepEqual(argvOf(vm), ["podman", "machine", "rm", "-f", "podman-machine-default"]);
    assert.equal(factsOf(vm)["lastStart"], 1_780_300_800);
    assert.match(vm?.why ?? "", /last started 2026-06-01/);
  });

  test("a deletion is only ever the deeper choice, and never for a running instance", async () => {
    const found = await run();
    const deletions = found.proposals.filter((one) => one.kind === "DeleteInstance");
    assert.equal(deletions.length, 3);
    assert.ok(deletions.every((one) => modeOf(one) === "Deeper" && one.risk === "High"));
    assert.deepEqual(of(found, "colima:default", "DeleteInstance"), []);
    assert.deepEqual(of(found, "lima:dev", "DeleteInstance"), []);
  });

  test("OrbStack and Docker Desktop have no deleting command: the deeper choice is reported only", async () => {
    const found = await run();
    for (const key of ["orbstack", "dockerDesktop"]) {
      const [hand] = of(found, key, "DeeperByHand");
      assert.equal(hand?.effect._tag, "ReportOnly", key);
      assert.equal(modeOf(hand), "Deeper");
    }
  });

  test("a running Podman machine is pruned through its connection; what it frees only Podman knows", async () => {
    const running = fixture("containers/podman-machines.json").replace(
      '"Running": false',
      '"Running": true',
    );
    const found = await run({ "podman machine list --format json": running });
    const prunes = of(found, "podman:podman-machine-default").filter((one) =>
      one.kind.startsWith("Podman"),
    );
    assert.deepEqual(
      prunes.map((one) => argvOf(one).join(" ")),
      [
        "podman --connection podman-machine-default image prune -f",
        "podman --connection podman-machine-default image prune -f -a --filter until=720h",
      ],
    );
    assert.ok(prunes.every((one) => one.frees._tag === "Unknown"));
    assert.deepEqual(of(found, "podman:podman-machine-default", "DeleteInstance"), []);
  });
});

describe("measure and verify", () => {
  test("Docker's breakdown fits in the instance's data, with the disk image's rest", async () => {
    const found = await run();
    const view = found.owned.find((one) => one.owner.key === "dockerDesktop");
    assert.ok(view && dockerDriver.measure);
    const [breakdown] = await Effect.runPromise(
      dockerDriver.measure(view).pipe(Effect.provide(machine(world()))),
    );
    const sum = breakdown?.parts.reduce((total, part) => total + part.bytes, 0);
    assert.equal(sum, 50_000_000_000);
  });

  test("a prune that would now free well beyond what was planned stays; as planned it goes", async () => {
    const found = await run();
    const [prune] = of(found, "dockerDesktop", "PruneDanglingImages");
    assert.ok(prune);
    assert.deepEqual(await verifyOn(dockerDriver, prune, found.map, world()), { _tag: "Go" });
    const grown = fixture("docker/system-df-v.json").replace(
      '"UniqueSize":"82.55MB"',
      '"UniqueSize":"900MB"',
    );
    const verdict = await verifyOn(
      dockerDriver,
      prune,
      found.map,
      world({ "docker --context desktop-linux system df -v --format json": grown }),
    );
    assert.match(verdict._tag === "Stop" ? (verdict.reasons[0] ?? "") : "", /would now free 900/);
  });

  test("a prune whose engine stopped stays", async () => {
    const found = await run();
    const [prune] = of(found, "colima:default", "PruneBuildCache");
    assert.ok(prune);
    const stopped = fixture("containers/colima-list.jsonl").replace('"Running"', '"Stopped"');
    assert.deepEqual(
      await verifyOn(dockerDriver, prune, found.map, world({ "colima list --json": stopped })),
      {
        _tag: "Stop",
        reasons: ["the container engine is not running now"],
      },
    );
  });

  test("a VM started since its deletion was planned is not deleted", async () => {
    const found = await run();
    const [deletion] = of(found, "lima:k8s", "DeleteInstance");
    assert.ok(deletion);
    const started = fixture("containers/limactl-list.jsonl").replace('"Stopped"', '"Running"');
    assert.deepEqual(
      await verifyOn(dockerDriver, deletion, found.map, world({ "limactl list --json": started })),
      {
        _tag: "Stop",
        reasons: ["it is not stopped (Running)"],
      },
    );
  });
});

describe("law GD1: every guard the driver plans stops its step", () => {
  const coverage = guardCoverage(dockerDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    await checkGuards(coverage, machineWith({}));
    // Stopped containers and volumes nothing mounts, removable one by one.
    await checkGuards(
      coverage,
      machineWith({
        "docker --context desktop-linux system df -v --format json":
          fixture("docker/df-verbose.json"),
      }),
    );
    // A running Podman machine, pruned through its connection.
    const running = fixture("containers/podman-machines.json").replace(
      '"Running": false',
      '"Running": true',
    );
    await checkGuards(coverage, machineWith({ "podman machine list --format json": running }));
  });
});
