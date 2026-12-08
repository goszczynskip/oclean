// The downloads driver: each top-level item of ~/Downloads is claimed (not
// hidden files, not downloads in flight); an installer, or an archive
// extracted next to it, left alone for a week goes to the Trash ticked and
// low risk; anything else left alone for a month goes too, never ticked, high
// risk and lost; last use is Spotlight's with the last change, or else the
// newest of change, access and when it was added; a folder's includes what
// changed inside it; nothing when ~/Downloads leads elsewhere; verify stops
// when the item was used since it was planned.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect, Layer } from "effect";
import { resolveConfig } from "../src/domain/config.ts";
import { AbsolutePath, DAY_SECONDS, EpochSeconds } from "../src/domain/primitives.ts";
import { downloadsDriver } from "../src/engine/drivers/downloads/driver.ts";
import { archiveStem, kindOf } from "../src/engine/drivers/downloads/kinds.ts";
import { isDue, safetyOf } from "../src/engine/action.ts";
import type { PathStat } from "../src/engine/host.ts";
import { at, HOME, NOW } from "./support/constants.ts";
import { probes } from "./support/engine.ts";
import { machine, surveyOf, type TestHost } from "./support/engineWorld.ts";
import { guardCoverage, onLayer } from "./support/guardStops.ts";
import { configFile } from "./support/world.ts";

const root = at("Downloads");
const item = (name: string) => AbsolutePath.make(`${root}/${name}`);
const ago = (days: number) => EpochSeconds.make(NOW - days * DAY_SECONDS);
// As mdls prints a date: "2033-05-08 03:33:20 +0000".
const spotlight = (days: number | null) =>
  days === null
    ? ""
    : `${new Date(ago(days) * 1000).toISOString().slice(0, 19).replace("T", " ")} +0000`;

interface Item {
  readonly name: string;
  readonly kind?: PathStat["kind"];
  readonly modified: number;
  readonly accessed?: number;
  readonly added?: number | null;
  readonly lastUsed?: number | null;
}

const items: ReadonlyArray<Item> = [
  { name: "Setup.dmg", modified: 40, lastUsed: 10 },
  { name: "Fresh.pkg", modified: 2, lastUsed: 2 },
  { name: "tool.zip", modified: 12, lastUsed: 12 },
  { name: "tool", kind: "directory", modified: 100, lastUsed: null, added: 100 },
  { name: "lonely.zip", modified: 12, lastUsed: 12 },
  { name: "report.pdf", modified: 60, lastUsed: 40 },
  { name: "recent.pdf", modified: 60, lastUsed: 5 },
  { name: "previewed.pdf", modified: 60, accessed: 2, added: 60, lastUsed: null },
];

const MDLS = "mdls -raw -nullMarker  -name kMDItemDateAdded -name kMDItemLastUsedDate";

const datesOf = (chosen: ReadonlyArray<Item>) =>
  chosen
    .flatMap((one) => [spotlight(one.added ?? null), spotlight(one.lastUsed ?? null)])
    .join("\0");

const statOf = (one: Item): PathStat => ({
  kind: one.kind ?? "file",
  bytes: 1,
  modified: ago(one.modified),
  accessed: ago(one.accessed ?? one.modified),
  device: 1,
  inode: 1,
});

const sorted = items.toSorted((a, b) => (item(a.name) < item(b.name) ? -1 : 1));

const downloadsHost = (overrides: TestHost = {}): TestHost => ({
  folders: {
    [HOME]: ["Downloads"],
    [root]: [...items.map((one) => one.name), ".DS_Store", "movie.crdownload"],
  },
  answers: { [`${MDLS} ${sorted.map((one) => item(one.name)).join(" ")}`]: datesOf(sorted) },
  stats: Object.fromEntries(items.map((one) => [item(one.name), statOf(one)])),
  changed: { [item("tool")]: ago(100) },
  ...overrides,
});

const world = (host: TestHost = downloadsHost()) => ({
  drivers: [downloadsDriver],
  rules: [],
  host,
  sizes: Object.fromEntries([[root, 10_000], ...items.map((one) => [item(one.name), 100])]),
});

const surveyed = (host?: TestHost, days?: { installer: number; idle: number }) => {
  const config =
    days === undefined
      ? undefined
      : resolveConfig(
          {
            ...configFile,
            downloads: { installer_days: days.installer, idle_days: days.idle },
          },
          HOME,
        );
  return surveyOf({ ...world(host), rules: [], ...(config === undefined ? {} : { config }) });
};

const summary = (found: Awaited<ReturnType<typeof surveyed>>) =>
  found.proposals.map((one) => [
    one.targets[0].split("/").at(-1),
    one.kind,
    one.risk,
    one.preselect,
  ]);

describe("what an item of ~/Downloads is", () => {
  test("installers, archives extracted next to them, files, and what is skipped", () => {
    const siblings = new Set(["tool", "Foo.app", "data"]);
    assert.equal(kindOf("Setup.dmg", siblings), "Installer");
    assert.equal(kindOf("Thing.MPKG", siblings), "Installer");
    assert.equal(kindOf("tool.zip", siblings), "OpenedArchive");
    assert.equal(kindOf("Foo.app.zip", siblings), "OpenedArchive");
    assert.equal(kindOf("data.tar.gz", siblings), "OpenedArchive");
    assert.equal(kindOf("other.zip", siblings), "File");
    assert.equal(kindOf(".DS_Store", siblings), "Skipped");
    assert.equal(kindOf("movie.crdownload", siblings), "Skipped");
    assert.equal(kindOf("big.iso.part", siblings), "Skipped");
    assert.equal(archiveStem("x.tar.zst"), "x");
    assert.equal(archiveStem(".zip"), null);
  });
});

describe("the downloads driver's graph", () => {
  test("~/Downloads holds each item as a node; each action removes its item whole; an idle file is Destructive", async () => {
    const found = await surveyed();
    const nodes = found.graphs.find((one) => one.owner.driver === "downloads")?.nodes ?? [];
    const parentOf = new Map(
      nodes.map((one) => [one.id as string, one.parent?._tag === "Node" ? one.parent.id : null]),
    );
    assert.equal(parentOf.get(`part:${root}`), null);
    assert.equal(parentOf.get(`part:${item("report.pdf")}`), `part:${root}`);
    for (const proposal of found.proposals) {
      assert.deepEqual(proposal.node, { id: `part:${proposal.targets[0]}`, whole: true });
      assert.equal(isDue(proposal), true);
    }
    const safety = (name: string) =>
      safetyOf(found.proposals.find((one) => one.targets[0] === item(name)) ?? assert.fail(name));
    // Lost wins over the Trash: the owner's own file is gone once it is emptied.
    assert.equal(safety("report.pdf"), "Destructive");
    assert.equal(safety("Setup.dmg"), "Safe");
  });
});

describe("the downloads driver", () => {
  test("used installers are ticked and low risk; idle files are never ticked, high risk and lost", async () => {
    const found = await surveyed();
    assert.deepEqual(summary(found), [
      ["Setup.dmg", "TrashUsedInstaller", "Low", true],
      ["report.pdf", "TrashIdleDownload", "High", false],
      ["tool", "TrashIdleDownload", "High", false],
      ["tool.zip", "TrashUsedInstaller", "Low", true],
    ]);
    const report = found.proposals.find((one) => one.targets[0] === item("report.pdf"));
    assert.equal(report?.regenerates, "Lost");
    assert.deepEqual(report?.effect, { _tag: "Trash", paths: [item("report.pdf")] });
    assert.deepEqual(report?.frees, { _tag: "Known", bytes: 100 });
    assert.deepEqual(
      report?.guards.map((guard) => guard._tag),
      ["NotProtected", "NotCloudFolder", "NoOpenHandles", "NotModifiedSince", "SameMedium"],
    );
  });

  test("hidden files and downloads in flight are not claimed", async () => {
    const found = await surveyed();
    assert.equal(found.map.claims.get(item(".DS_Store")), undefined);
    assert.equal(found.map.claims.get(item("movie.crdownload")), undefined);
    assert.equal(found.map.claims.get(item("report.pdf"))?.owner.driver, "downloads");
  });

  test("the thresholds come from config.json", async () => {
    const found = await surveyed(undefined, { installer: 20, idle: 50 });
    assert.deepEqual(summary(found), [["tool", "TrashIdleDownload", "High", false]]);
  });

  test("a folder changed inside lately is not idle; one that cannot be told is kept", async () => {
    const lately = await surveyed(downloadsHost({ changed: { [item("tool")]: ago(3) } }));
    assert.ok(!lately.proposals.some((one) => one.targets[0] === item("tool")));
    const unknown = await surveyed(downloadsHost({ changed: {} }));
    assert.ok(!unknown.proposals.some((one) => one.targets[0] === item("tool")));
  });

  test("an item moved in lately is not idle, whatever its own times say", async () => {
    // Setup.dmg and report.pdf were downloaded long ago and moved back into ~/Downloads yesterday:
    // a move changes only their status time.
    const moved = await surveyed(
      downloadsHost({ moved: { [item("Setup.dmg")]: ago(1), [item("report.pdf")]: ago(1) } }),
    );
    assert.deepEqual(summary(moved), [
      ["tool", "TrashIdleDownload", "High", false],
      ["tool.zip", "TrashUsedInstaller", "Low", true],
    ]);
    // A move older than the threshold does not keep it.
    const earlier = await surveyed(downloadsHost({ moved: { [item("report.pdf")]: ago(45) } }));
    assert.ok(earlier.proposals.some((one) => one.targets[0] === item("report.pdf")));
  });

  test("when Spotlight cannot answer, nothing is proposed", async () => {
    const found = await surveyed(downloadsHost({ answers: {} }));
    assert.deepEqual(found.proposals, []);
  });

  test("a Downloads folder that leads elsewhere is left alone", async () => {
    const elsewhere = at("Library/CloudStorage/OneDrive-Acme/Downloads");
    const found = await surveyed(downloadsHost({ links: { [root]: elsewhere } }));
    assert.equal(found.map.claims.get(root), undefined);
    assert.deepEqual(found.proposals, []);
  });

  test("verify stops when the item was used since it was planned", async () => {
    const found = await surveyed();
    const report = found.proposals.find((one) => one.targets[0] === item("report.pdf"));
    assert.ok(report);
    const opened = { ...items.find((one) => one.name === "report.pdf"), lastUsed: 1 } as Item;
    const later = downloadsHost({
      answers: { [`${MDLS} ${item("report.pdf")}`]: datesOf([opened]) },
    });
    const verdict = await Effect.runPromise(
      downloadsDriver
        .verify(report, { map: found.map, home: HOME, running: [], attended: true })
        .pipe(Effect.provide(Layer.merge(machine(world(later)), probes()))),
    );
    assert.deepEqual(verdict, {
      _tag: "Stop",
      reasons: ["report.pdf was used since it was planned"],
    });
    const same = downloadsHost({
      answers: {
        [`${MDLS} ${item("report.pdf")}`]: datesOf(
          items.filter((one) => one.name === "report.pdf"),
        ),
      },
    });
    const still = await Effect.runPromise(
      downloadsDriver
        .verify(report, { map: found.map, home: HOME, running: [], attended: true })
        .pipe(Effect.provide(Layer.merge(machine(world(same)), probes()))),
    );
    assert.deepEqual(still, { _tag: "Go" });
  });
});

describe("verify, against a move", () => {
  test("verify stops when an item was moved in at its path since it was planned", async () => {
    const found = await surveyed();
    const report = found.proposals.find((one) => one.targets[0] === item("report.pdf"));
    assert.ok(report);
    const opened = items.filter((one) => one.name === "report.pdf");
    const later = downloadsHost({
      answers: { [`${MDLS} ${item("report.pdf")}`]: datesOf(opened) },
      moved: { [item("report.pdf")]: NOW + 60 },
    });
    const verdict = await Effect.runPromise(
      downloadsDriver
        .verify(report, { map: found.map, home: HOME, running: [], attended: true })
        .pipe(Effect.provide(Layer.merge(machine(world(later)), probes()))),
    );
    assert.deepEqual(verdict, {
      _tag: "Stop",
      reasons: ["report.pdf changed or was moved in since it was planned"],
    });
  });
});

// Law C2 (owner report 2026-12-05: run 1 skipped seven .zip and .dmg of ~/Downloads, "could not
// tell when … was last used"): mdls puts a NUL between values, not after each, so a file never
// opened answers "<added>\0" alone; its last use is told, and its step goes on.
describe("law C2: a download never opened is told", () => {
  test("verify goes on for an installer Spotlight has no last use of", async () => {
    const never: Item = { name: "Hex.dmg", modified: 40, added: 40, lastUsed: null };
    const host = downloadsHost({
      folders: { [HOME]: ["Downloads"], [root]: ["Hex.dmg"] },
      answers: { [`${MDLS} ${item("Hex.dmg")}`]: datesOf([never]) },
      stats: { [item("Hex.dmg")]: statOf(never) },
      changed: {},
    });
    const hexWorld = { ...world(host), sizes: { [root]: 10_000, [item("Hex.dmg")]: 100 } };
    const found = await surveyOf(hexWorld);
    const hex = found.proposals.find((one) => one.targets[0] === item("Hex.dmg"));
    assert.ok(hex, "a week-old installer is proposed");
    // As mdls answered for the owner's Hex.dmg: the date added, a NUL, and nothing after it.
    assert.match(datesOf([never]), /^[^\0]+\0$/);
    const verdict = await Effect.runPromise(
      downloadsDriver
        .verify(hex, { map: found.map, home: HOME, running: [], attended: true })
        .pipe(Effect.provide(Layer.merge(machine(hexWorld), probes()))),
    );
    assert.deepEqual(verdict, { _tag: "Go" });
  });
});

describe("law GD1: every guard the downloads driver plans stops its step", () => {
  const coverage = guardCoverage(downloadsDriver);

  test("each guard of each planned step, failing alone, stops it", async () => {
    const found = await surveyed();
    // As mdls prints it: each value ended by a NUL.
    const single = Object.fromEntries(
      items.map((one) => [`${MDLS} ${item(one.name)}`, `${datesOf([one])}\0`]),
    );
    const host = downloadsHost({ answers: { ...downloadsHost().answers, ...single } });
    await coverage.check(found.proposals, {
      run: onLayer(machine(world(host))),
      map: found.map,
      home: HOME,
    });
  });
});
