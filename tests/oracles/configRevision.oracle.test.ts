// Config revisions by meaning (laws CR1–CR3, owner report 2026-12-05: after the driver-sections
// migration rewrote revision 1, the first read of the same config.json recorded revision 2, and
// every run from the measurement taken on revision 1 was refused "config.json changed"): on a store
// whose revision of config.json was recorded as this version records it, or as a migration left it
// (another key order, its old sha256), config.json written again with its keys and its lists of
// names in another order is the same revision (CR1, CR3), and any change of what it means (a
// threshold, a list's entries, a key it left out, a switch, an owner of a path) is a new revision,
// the newest (CR2).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { boolean, constantFrom, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { Effect, Schema } from "effect";
import { ConfigFile } from "../../src/domain/configFile.ts";
import { EpochSeconds } from "../../src/domain/primitives.ts";
import { DriverId } from "../../src/engine/ids.ts";
import { Store } from "../../src/store/Store.ts";
import { configFile } from "../support/world.ts";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";

const CHANGES = ["none", "threshold", "listEntry", "keyAdded", "switch", "ownership"] as const;
type Change = (typeof CHANGES)[number];

interface Plan {
  // How the first revision is stored: as this version records it, or as a migration left it.
  readonly stored: "synced" | "migrated";
  // How config.json is written again.
  readonly keysReversed: boolean;
  readonly listsReversed: boolean;
  readonly change: Change;
}

const historyArb = record({
  stored: constantFrom<Plan["stored"]>("synced", "migrated"),
  keysReversed: boolean(),
  listsReversed: boolean(),
  change: constantFrom(...CHANGES),
});

const encode = Schema.encodeSync(ConfigFile);
const decode = Schema.decodeUnknownSync(ConfigFile);

const BASE: ConfigFile = {
  ...configFile,
  apps: { ...configFile.apps, keep: [...configFile.apps.keep, "org.example.second" as never] },
};

// Keys in reverse order at every level, lists as they are.
const keysReversed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map((item) => keysReversed(item));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .toReversed()
      .map(([key, inner]) => [key, keysReversed(inner)]),
  );
};

const CHANGED: Record<Change, (file: ConfigFile) => ConfigFile> = {
  none: (file) => file,
  threshold: (file) => ({
    ...file,
    repos: { ...file.repos, archive_days: file.repos.archive_days + 1 },
  }),
  listEntry: (file) => ({
    ...file,
    apps: { ...file.apps, keep: [...file.apps.keep, "com.example.new" as never] },
  }),
  keyAdded: (file) => ({ ...file, measure_max_age_hours: 12 }),
  switch: (file) => ({
    ...file,
    sources: { ...file.sources, caches: !(file.sources?.caches ?? false) },
  }),
  ownership: (file) => ({
    ...file,
    ownership: { ...file.ownership, "~/Library/Caches/x": DriverId.make("homebrew") },
  }),
};

const changed = (file: ConfigFile, change: Change): ConfigFile => CHANGED[change](file);

// config.json as written again.
const rewritten = (plan: Plan): ConfigFile => {
  const encoded = encode(changed(BASE, plan.change)) as unknown as {
    apps: { keep: Array<string> };
    repos: { roots: Array<string> };
  };
  const lists = plan.listsReversed
    ? {
        ...encoded,
        apps: { ...encoded.apps, keep: encoded.apps.keep.toReversed() },
        repos: { ...encoded.repos, roots: encoded.repos.roots.toReversed() },
      }
    : encoded;
  return decode(plan.keysReversed ? keysReversed(lists) : lists);
};

const AT = EpochSeconds.make(1_800_000_000);

const synced = (file: string, config: ConfigFile) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* Store).syncConfigRevision(config, AT);
    }).pipe(Effect.provide(Store.layer(file))),
  );

// As the driver-sections migration left a revision: its body in another key order, its old sha256.
const asMigrated = (file: string) => {
  const sqlite = new Database(file);
  try {
    sqlite
      .prepare("UPDATE config_revision SET body = ?, sha256 = ? WHERE id = 1")
      .run(JSON.stringify(keysReversed(encode(BASE))), "0".repeat(64));
  } finally {
    sqlite.close();
  }
};

const drive = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const folder = mkdtempSync(join(tmpdir(), "oclean-revisions-"));
  const file = join(folder, "cleanup.db");
  try {
    const first = await synced(file, BASE);
    if (plan.stored === "migrated") asMigrated(file);
    const again = await synced(file, rewritten(plan));
    observe("revisions", { first: first.id, again: again.id, newest: again.file });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

// What the changes touch, each list as a set.
const saying = (file: ConfigFile) => ({
  keep: file.apps.keep.toSorted(),
  roots: file.repos.roots.toSorted(),
  archiveDays: file.repos.archive_days,
  maxAge: file.measure_max_age_hours ?? null,
  caches: file.sources?.caches ?? null,
  ownership: file.ownership ?? null,
});

const check = (plan: Plan, observations: ReadonlyArray<{ checkpoint: string; value: unknown }>) => {
  const seen = observations.find((one) => one.checkpoint === "revisions")?.value as {
    first: number;
    again: number;
    newest: ConfigFile;
  };
  const same = plan.change === "none";
  const law =
    plan.stored === "migrated"
      ? "CR3 a revision a migration wrote another way is the same revision once the store opens"
      : same
        ? "CR1 the same config written another way (keys, lists of names in another order) shares its revision"
        : "CR2 a change of what the config means makes a new revision, the newest";
  const verdict: Verdict | undefined =
    differs("revisions", law, seen.first === seen.again, same) ??
    differs(
      "revisions",
      "CR2 the newest revision says what config.json says",
      saying(seen.newest),
      saying(changed(BASE, plan.change)),
    );
  return verdict ?? pass;
};

const FIXED: ReadonlyArray<{ readonly name: string; readonly history: Plan }> = [
  {
    name: "as the migration left it, read again: the same revision (the owner's database)",
    history: { stored: "migrated", keysReversed: false, listsReversed: false, change: "none" },
  },
  {
    name: "lists of names in another order: the same revision",
    history: { stored: "synced", keysReversed: false, listsReversed: true, change: "none" },
  },
  {
    name: "a key it left out, written: a new revision",
    history: { stored: "synced", keysReversed: true, listsReversed: false, change: "keyAdded" },
  },
];

oracleProperty<Plan, null>({
  id: "configRevision",
  law: {
    statement:
      "For a revision of config.json recorded as this version records it or as a migration left it (another key order, its old sha256), config.json written again with its keys and its lists of names in another order is the same revision (CR1, CR3), and any change of what it means (a threshold, a list's entries, a key it left out, a switch, the owner of a path) makes a new revision, the newest (CR2)",
    authority:
      "owner report 2026-12-05 (after the driver-sections migration, every run was refused: config.json changed, though nobody changed it) and the fix asked: revisions are identified by meaning; the owner's database recovers with no new measurement",
    limits:
      "One base config (two roots, two kept apps); the meaning compared is the encoded file's, so a key written out with its default value is a new revision (when unsure, a run asks for a new measurement)",
  },
  owns: [
    "src/store/config.ts#meaningOf",
    "src/store/config.ts#canonicalJson",
    "src/store/config.ts#canonicalRevisions",
  ],
  histories: { arbitrary: historyArb, runs: 60, fixedSeeds: [1], fixed: FIXED },
  model: () => null,
  driver: recording(drive),
  check: (history, observations) => thrownVerdict(observations) ?? check(history, observations),
});
