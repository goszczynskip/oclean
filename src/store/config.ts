// A revision is known by what the config means, not how the file is written: its sha256 is of the
// meaning (meaningOf: keys and lists of names in a fixed order), its body the file with its keys
// sorted, so two files of one meaning share a revision and any change of meaning makes a new one. Recorded only when it differs from the
// newest revision, so the newest is the one in force. Laws: tests/oracles/configRevision.oracle.test.ts
import { createHash } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { Effect, Option, Schema } from "effect";
import { ConfigFile } from "../domain/configFile.ts";
import { ConfigRevisionId, EpochSeconds, Sha256Hex } from "../domain/primitives.ts";
import type { ConfigRevision } from "../domain/records.ts";
import { attempt, decoded, type Fx } from "./attempt.ts";
import type { Db } from "./db.ts";
import * as tables from "./schema.ts";

type RevisionRow = typeof tables.configRevision.$inferSelect;

// A row as a ConfigRevision: the body is the config file as JSON.
const RevisionFromRow = Schema.Struct({
  id: ConfigRevisionId,
  createdAt: EpochSeconds,
  sha256: Sha256Hex,
  file: Schema.fromJsonString(ConfigFile),
});

const encodeFile = Schema.encodeSync(ConfigFile);
const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(ConfigFile));

const isPrimitive = (value: unknown) => value === null || typeof value !== "object";

const textOf = (value: unknown) => JSON.stringify(value);

// Object keys sorted at every level; with `sets`, a list of plain values (paths, bundle ids,
// names) in sorted order too: such a list is a set, its order means nothing (configDiff says the
// same). A list of objects (artifact rules) keeps its order.
const canonical = (value: unknown, sets: boolean): unknown => {
  if (Array.isArray(value)) {
    const inner = value.map((item) => canonical(item, sets));
    return sets && inner.every((item) => isPrimitive(item))
      ? inner.toSorted((a, b) => (textOf(a) < textOf(b) ? -1 : textOf(a) > textOf(b) ? 1 : 0))
      : inner;
  }
  if (isPrimitive(value)) return value;
  const entries = Object.entries(value as object).toSorted(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries.map(([key, inner]) => [key, canonical(inner, sets)]));
};

// The config file as the store keeps it: keys sorted, lists as written (a run reads it back).
export const canonicalJson = (file: ConfigFile) => textOf(canonical(encodeFile(file), false));

const sha256Of = (text: string) => createHash("sha256").update(text).digest("hex");

// What the config means, as a revision's sha256 says it: equal for files that differ only in how
// they are written (key order, the order of a list of names or paths).
export const meaningOf = (file: ConfigFile) =>
  Sha256Hex.make(sha256Of(textOf(canonical(encodeFile(file), true))));

const newestRow = (db: Db): RevisionRow | undefined =>
  db.select().from(tables.configRevision).orderBy(desc(tables.configRevision.id)).limit(1).get();

const rowById = (db: Db, id: number): RevisionRow | undefined =>
  db.select().from(tables.configRevision).where(eq(tables.configRevision.id, id)).get();

// The newest revision if it means the same, or a new one.
const syncRow = (db: Db, file: ConfigFile, at: number): RevisionRow =>
  db.transaction((tx) => {
    const body = canonicalJson(file);
    const sha256 = meaningOf(file);
    const newest = tx
      .select()
      .from(tables.configRevision)
      .orderBy(desc(tables.configRevision.id))
      .limit(1)
      .get();
    if (newest?.sha256 === sha256) return newest;
    return tx
      .insert(tables.configRevision)
      .values({ createdAt: at, sha256, body })
      .returning()
      .get();
  });

// Every recorded revision in its canonical text, with that text's sha256. A body written another
// way (a migration rewrote it in SQL, keeping the old sha256; an older version did not sort its
// lists) is written again: a measurement taken on it still matches the same config. A body that is
// no config this version reads stays as it is. Idempotent; run on every open (migrated.ts).
export const canonicalRevisions = (db: Db) => {
  for (const row of db.select().from(tables.configRevision).all()) {
    const file = decodeBody(row.body);
    if (Option.isNone(file)) continue;
    const body = canonicalJson(file.value);
    const sha256 = meaningOf(file.value);
    if (body === row.body && sha256 === row.sha256) continue;
    db.update(tables.configRevision)
      .set({ body, sha256 })
      .where(eq(tables.configRevision.id, row.id))
      .run();
  }
};

const revisionOf = (row: RevisionRow): Fx<ConfigRevision> =>
  decoded(RevisionFromRow, "read config revision")({ ...row, file: row.body });

const revisionOrNull = (row: RevisionRow | undefined): Fx<ConfigRevision | null> =>
  row === undefined ? Effect.succeed(null) : revisionOf(row);

export const configApi = (db: Db) => ({
  latestConfigRevision: attempt("read config revision", () => newestRow(db)).pipe(
    Effect.flatMap(revisionOrNull),
  ),
  configRevision: (id: ConfigRevisionId) =>
    attempt("read config revision", () => rowById(db, id)).pipe(Effect.flatMap(revisionOrNull)),
  syncConfigRevision: (file: ConfigFile, at: EpochSeconds) =>
    attempt("record config revision", () => syncRow(db, file, at)).pipe(Effect.flatMap(revisionOf)),
});
