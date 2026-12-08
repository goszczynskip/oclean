// `du -a` lists files with local blocks without downloading (Apple's du skips dataless folders).
// Whatever the machine cannot tell is left out: null for the whole folder when its listing or the
// cloud status could not be read.
import { dirname } from "node:path";
import { Effect, Option } from "effect";
import { type AbsolutePath, DAY_SECONDS, type EpochSeconds } from "../../../domain/primitives.ts";
import { Host } from "../../host.ts";
import { pathOf } from "../../walker.ts";
import { lastUses } from "../shared/lastUsed.ts";
import { heldBack } from "./status.ts";

// Smaller files free little and cost a probe each.
export const MIN_FILE_BYTES = 1_000_000;

export interface LocalFile {
  readonly path: AbsolutePath;
  readonly bytes: number;
}

// `du -a -k` lines ("<kilobytes>\t<path>"): the files (paths no other line
// is inside) holding at least MIN_FILE_BYTES on this disk.
export const localFiles = (said: string): ReadonlyArray<LocalFile> => {
  const rows = said.split("\n").flatMap((line) => {
    const tab = line.indexOf("\t");
    const kilobytes = Number(line.slice(0, tab));
    const path = Option.getOrNull(pathOf(line.slice(tab + 1)));
    if (tab < 1 || !Number.isInteger(kilobytes) || path === null) return [];
    return [{ path, bytes: kilobytes * 1024 }];
  });
  const folders = new Set(rows.map((row) => dirname(row.path)));
  return rows.filter((row) => !folders.has(row.path) && row.bytes >= MIN_FILE_BYTES);
};

const runOr = (argv: readonly [string, ...Array<string>]) =>
  Effect.gen(function* () {
    const said = yield* (yield* Host).run(argv).pipe(Effect.option);
    return Option.getOrNull(said);
  });

// The files that may lose their local copy now; null when it cannot be told.
export const evictable = (files: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const kept = yield* heldBack(runOr, files);
    if (kept === null) return null;
    const keep = new Set(kept);
    return files.filter((file) => !keep.has(file));
  });

// The idle local copies below `folder`; null when it cannot be told.
export const idleFiles = (folder: AbsolutePath, days: number, now: EpochSeconds) =>
  Effect.gen(function* () {
    const said = yield* runOr(["du", "-a", "-k", "-x", folder]);
    if (said === null) return null;
    const local = localFiles(said);
    const uses = yield* lastUses(local.map((file) => file.path));
    const before = now - days * DAY_SECONDS;
    const idle = local.filter((file) => {
      const used = uses.get(file.path);
      return used !== undefined && used <= before;
    });
    const ready = yield* evictable(idle.map((file) => file.path));
    if (ready === null) return null;
    const chosen = new Set(ready);
    return idle.filter((file) => chosen.has(file.path));
  });
