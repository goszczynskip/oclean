// - opencode.db: VACUUM gives back its free-list pages (often GBs), only while no OpenCode runs and
//   nothing holds it open; Medium: it rewrites the whole file and needs as much free space;
// - storage/ (the JSON store from before SQLite): reported, since nothing here can tell that the
//   running version no longer reads it.
// Never: auth.json, mcp-auth.json, account.json (credentials).
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { AbsolutePath, Bytes, EpochSeconds } from "../../../domain/primitives.ts";
import type { Regenerates } from "../../action.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { OwnedView, SurveyContext } from "../../driver.ts";
import type { Guard } from "../../guard.ts";
import { Host } from "../../host.ts";
import { ActionKind, DriverId, OwnerKey } from "../../ids.ts";
import { idleEntries } from "../shared/probes.ts";
import {
  freesOf,
  type Held,
  nonEmpty,
  notice,
  toolProposal,
  trashProposal,
} from "../shared/proposals.ts";

export const VacuumDatabase = ActionKind.make("VacuumDatabase");
export const TrashToolData = ActionKind.make("TrashToolData");
export const ToolDataFacts = Schema.Struct({ part: Schema.String, plannedAt: EpochSeconds });

export const OPENCODE: OwnerRef = {
  driver: DriverId.make("devToolData"),
  key: OwnerKey.make("opencode"),
  label: "OpenCode",
};

const VACUUM_AT_LEAST = 100 * 1024 * 1024;
const WEEK_MINUTES = 7 * 1440;
const idle: Guard = {
  _tag: "ProcessNotRunning",
  bundleIds: [],
  names: ["opencode", "opencode-cli", "OpenCode"],
  bundlePaths: [],
};

const PARTS = ["opencode.db", "snapshot", "storage", "bin", "log", "tool-output"] as const;

const claim = (path: AbsolutePath, facet: string): Claim => ({
  path,
  owner: OPENCODE,
  strength: "Exact",
  evidence: [{ _tag: "Name", name: "OpenCode", source: "~/.local/share/opencode" }],
  facet,
  boundary: null,
});

// `sqlite3 -json … "select id, worktree from project"`.
const Projects = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ id: Schema.String, worktree: Schema.String })),
);

// Snapshot folders whose project is unknown to OpenCode or gone from disk;
// none when the database cannot be read.
const orphanSnapshots = (root: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const db = AbsolutePath.make(join(root, "opencode.db"));
    const said = yield* host
      .run(["sqlite3", "-readonly", "-json", db, "select id, worktree from project"])
      .pipe(Effect.option);
    const projects = Option.isSome(said)
      ? Schema.decodeOption(Projects)(said.value.trim() === "" ? "[]" : said.value)
      : Option.none();
    if (Option.isNone(projects)) return [];
    const ids = yield* host.list(AbsolutePath.make(join(root, "snapshot")));
    const orphans = yield* Effect.forEach(ids, (id) => {
      const project = projects.value.find((one) => one.id === id);
      if (project === undefined) return Effect.succeed([id]);
      return host
        .exists(AbsolutePath.make(project.worktree))
        .pipe(Effect.map((there) => (there ? [] : [id])));
    });
    return orphans.flat().map((id) => AbsolutePath.make(join(root, "snapshot", id)));
  });

export const opencodeClaims = (context: SurveyContext) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const root = AbsolutePath.make(join(context.home, ".local/share/opencode"));
    if (!(yield* host.exists(root))) return [];
    const names = new Set(yield* host.list(root));
    const parts = PARTS.filter((part) => names.has(part)).map((part) =>
      claim(AbsolutePath.make(join(root, part)), part),
    );
    const orphans = (yield* orphanSnapshots(root)).map((path) => claim(path, "orphan snapshot"));
    return [claim(root, "Data"), ...parts, ...orphans];
  });

// Pages on the free list, in bytes; null when sqlite3 could not tell.
export const freePages = (said: string): number | null => {
  const [pageSize, free] = said
    .trim()
    .split("\n")
    .map((line) => Number(line.trim()));
  if (pageSize === undefined || free === undefined) return null;
  return Number.isInteger(pageSize) && Number.isInteger(free) ? pageSize * free : null;
};

const vacuum = (one: Held, now: EpochSeconds) =>
  Effect.gen(function* () {
    const said = yield* (yield* Host)
      .run(["sqlite3", "-readonly", one.claim.path, "PRAGMA page_size; PRAGMA freelist_count;"])
      .pipe(Effect.option);
    const free = Option.isSome(said) ? freePages(said.value) : null;
    if (free === null || free < VACUUM_AT_LEAST) return null;
    const facts: typeof ToolDataFacts.Encoded = { part: "opencode.db", plannedAt: now };
    return toolProposal([one.claim.path], ["sqlite3", one.claim.path, "VACUUM"], {
      owner: OPENCODE,
      kind: VacuumDatabase,
      frees: { _tag: "Known", bytes: Bytes.make(free) },
      risk: "Medium",
      regenerates: "Rebuilt",
      guards: [idle, { _tag: "NoOpenHandles", paths: [one.claim.path] }],
      facts,
      why: "OpenCode's database: VACUUM rewrites it without its free pages; quit OpenCode first, and keep as much free space as the database takes. Sessions stay as they are.",
    });
  });

interface Parts {
  readonly paths: ReadonlyArray<AbsolutePath>;
  readonly why: string;
  // Every entry of the claim: what it frees is known.
  readonly whole: boolean;
}

// What comes back of each part: downloaded again, written again (logs),
// nothing the owner needs (finished tool calls' outputs); an orphan's undo
// history is lost.
const REGENERATES: Readonly<Record<string, Regenerates>> = {
  bin: "Redownloaded",
  log: "Rebuilt",
  "tool-output": "Unknown",
};

const trashParts = (one: Held, now: EpochSeconds, { paths, why, whole }: Parts) => {
  const chosen = nonEmpty(paths);
  if (chosen === null) return null;
  const facts: typeof ToolDataFacts.Encoded = { part: one.claim.facet ?? "", plannedAt: now };
  return trashProposal(chosen, {
    owner: OPENCODE,
    kind: TrashToolData,
    frees: whole ? freesOf([one.own]) : { _tag: "Unknown" },
    risk: "Low",
    regenerates: REGENERATES[one.claim.facet ?? ""] ?? "Lost",
    guards: [idle, { _tag: "NotModifiedSince", paths: chosen, since: now }],
    facts,
    why,
  });
};

const entriesOf = (path: AbsolutePath) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(path);
    return names.map((name) => AbsolutePath.make(join(path, name)));
  });

const WHY = {
  bin: "OpenCode's downloaded language servers and formatters; it downloads them again when needed.",
  log: "OpenCode's logs, a week old.",
  "tool-output": "Outputs of OpenCode's finished tool calls.",
  "orphan snapshot": "Undo history of a project OpenCode no longer knows or whose folder is gone.",
} as const;

const proposePart = (one: Held, now: EpochSeconds) =>
  Effect.gen(function* () {
    const facet = one.claim.facet ?? "";
    if (facet === "bin" || facet === "tool-output") {
      return trashParts(one, now, {
        paths: yield* entriesOf(one.claim.path),
        why: WHY[facet],
        whole: true,
      });
    }
    if (facet === "log") {
      const old = yield* idleEntries(one.claim.path, WEEK_MINUTES);
      return trashParts(one, now, { paths: [...(old ?? [])], why: WHY.log, whole: false });
    }
    if (facet === "orphan snapshot")
      return trashParts(one, now, { paths: [one.claim.path], why: WHY[facet], whole: true });
    return null;
  });

// What OpenCode's claims propose; the storage/ notice says why it stays.
export const proposeOpencode = (owned: OwnedView, one: Held, now: EpochSeconds) => {
  if (one.claim.facet === "opencode.db") return vacuum(one, now);
  if (one.claim.facet === "storage") {
    return Effect.succeed(
      notice({
        owner: owned.owner,
        target: one.claim.path,
        risk: "Medium",
        hint: "OpenCode's store from before SQLite (it migrated it into opencode.db). Remove it yourself once you are sure your OpenCode version no longer reads it.",
        open: one.claim.path,
      }),
    );
  }
  return proposePart(one, now);
};
