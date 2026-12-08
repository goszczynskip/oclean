// Laws: tests/oracles/config.oracle.test.ts (CF1–CF6), tests/oracles/configMedia.oracle.test.ts (CF7)
// The owner's rules, resolved from config.json (configFile.ts): absolute paths, and each driver's
// section as its own module resolves it (drivers/manifest.ts `sections`).
import { join, normalize } from "node:path";
import { Result, Schema } from "effect";
import { type SectionKey, sections } from "../engine/drivers/manifest.ts";
import type { DriverId } from "../engine/ids.ts";
import { AbsolutePath } from "./primitives.ts";
import { mediaRefusals, scansOf } from "./driverMedia.ts";
import type { Scan } from "./scan.ts";
import {
  ConfigFile,
  DEFAULT_DISK_STRIP,
  flatShapeRefusal,
  ignoreRefusal,
  sectionKeys,
  type Sources,
  sourcesOf,
} from "./configFile.ts";

type Sections = typeof sections;

// Each driver's section, resolved: `config.repos`, `config.apps`, ….
export type DriverConfigs = {
  readonly [K in SectionKey]: ReturnType<Sections[K]["resolve"]>;
};

export interface Config extends DriverConfigs {
  readonly sessionDir: AbsolutePath;
  // The Disk panel's line in OpenCode's bottom bar shows.
  readonly diskStrip: boolean;
  // The driver the owner chose per contested path.
  readonly ownership: ReadonlyMap<AbsolutePath, DriverId>;
  readonly sources: Sources;
  // What each driver of the manifest scans (driverMedia.ts).
  readonly scans: ReadonlyArray<Scan>;
}

// `text` with a leading `~/` resolved against the home folder.
export const expandTilde = (text: string, home: string) =>
  text.startsWith("~/") ? join(home, text.slice(2)) : text;

export const expand = (home: string) => (text: string) =>
  normalize(expandTilde(text, home)).replace(/(.)\/$/, "$1");

export const DEFAULT_SESSION_DIR = "~/.local/state/mac-cleanup";

// One section resolved; the cast joins the key to its own module's types.
const resolveSection = <K extends SectionKey>(
  key: K,
  file: ConfigFile,
  at: (text: string) => string,
): DriverConfigs[K] => {
  const section = sections[key] as unknown as {
    readonly resolve: (given: unknown, at: (text: string) => string) => DriverConfigs[K];
  };
  return section.resolve(file[key], at);
};

const resolveSections = (file: ConfigFile, at: (text: string) => string) =>
  Object.fromEntries(
    sectionKeys.map((key) => [key, resolveSection(key, file, at)]),
  ) as unknown as DriverConfigs;

export const resolveConfig = (file: ConfigFile, home: AbsolutePath): Config => {
  const at = expand(home);
  return {
    ...resolveSections(file, at),
    sessionDir: AbsolutePath.make(at(file.session_dir ?? DEFAULT_SESSION_DIR)),
    diskStrip: file.disk_strip ?? DEFAULT_DISK_STRIP,
    ownership: new Map(
      Object.entries(file.ownership ?? {}).map(([path, driver]) => [
        AbsolutePath.make(at(path)),
        driver,
      ]),
    ),
    sources: sourcesOf(file),
    scans: scansOf(file, at),
  };
};

// Every pair of entries of one list that name one folder once `~/`, `.`, `..`, doubled and
// trailing slashes are resolved, as `<list>: "<a>" and "<b>" name the same folder (<folder>)`.
const sameFolders = (list: string, entries: ReadonlyArray<string>, at: (text: string) => string) =>
  entries.flatMap((entry, index) => {
    const first = entries.findIndex((other) => at(other) === at(entry));
    return first < index
      ? [`${list}: "${entries[first]}" and "${entry}" name the same folder (${at(entry)})`]
      : [];
  });

const sectionFolders = (key: SectionKey, file: ConfigFile) => {
  const section = sections[key] as unknown as {
    readonly folders: (given: unknown) => Readonly<Record<string, ReadonlyArray<string>>>;
  };
  return Object.entries({ ...section.folders(file[key]), mounts: file[key]?.mounts ?? [] }).map(
    ([list, entries]) => [`${key}.${list}`, entries] as const,
  );
};

// Within one list of a section, and among `ownership`'s keys, two entries that name the same
// folder: each pair, named. Empty when there are none.
export const refusedEntries = (file: ConfigFile, home: AbsolutePath): ReadonlyArray<string> => {
  const at = expand(home);
  const lists = [
    ...sectionKeys.flatMap((key) => sectionFolders(key, file)),
    ["ownership", Object.keys(file.ownership ?? {})] as const,
  ];
  return lists.flatMap(([list, entries]) => sameFolders(list, entries, at));
};

// config.json as a run takes it: the old flat shape and the old global `ignore` refused, then the
// schema, then a medium a driver cannot scan (driverMedia.ts), then two entries naming one folder;
// else the file and what it resolves to.
export const loadConfig = (
  raw: unknown,
  home: AbsolutePath,
): Result.Result<{ readonly file: ConfigFile; readonly config: Config }, string> => {
  const flat = flatShapeRefusal(raw);
  if (flat !== null) return Result.fail(flat);
  const ignored = ignoreRefusal(raw);
  if (ignored !== null) return Result.fail(ignored);
  const decoded = Schema.decodeUnknownResult(ConfigFile)(raw);
  if (Result.isFailure(decoded)) return Result.fail(decoded.failure.message);
  const media = mediaRefusals(decoded.success);
  if (media.length > 0) return Result.fail(media.join("; "));
  const refused = refusedEntries(decoded.success, home);
  if (refused.length > 0) return Result.fail(refused.join("; "));
  return Result.succeed({ file: decoded.success, config: resolveConfig(decoded.success, home) });
};
