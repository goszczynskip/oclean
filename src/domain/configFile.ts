// The file keeps `~` in paths; config.ts resolves them. No Node here: the plugin's window decodes it.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { type DriverSwitch, driversOf, driverSwitchFields } from "./driverSwitches.ts";
import { type SectionKey, sections } from "../engine/drivers/manifest.ts";
import { DriverId } from "../engine/ids.ts";
import { about, Hours } from "./configSection.ts";
import { isPathText, PathText } from "./paths.ts";

export const sectionKeys = Object.keys(sections) as ReadonlyArray<SectionKey>;

// The driver the owner chose for a path two drivers claim equally strongly
// (engine/ownership.ts). Keys are paths as in the rest of the file (~/…).
const OwnershipFile = Schema.Record(Schema.String, DriverId).check(
  Schema.makeFilter(
    (record: Readonly<Record<string, string>>) =>
      Object.keys(record).every((key) => isPathText(key)),
    {
      expected: "paths that are absolute or start with ~/",
    },
  ),
);

// Where a run looks for things to clean besides repositories and apps. Each
// key is optional; a missing one takes its default. Besides the older
// category keys, each driver has its own (driverSwitches.ts).
const SourcesFile = Schema.Struct({
  ...driverSwitchFields,
  docker: Schema.optionalKey(Schema.Boolean),
  simulators: Schema.optionalKey(Schema.Boolean),
  caches: Schema.optionalKey(Schema.Boolean),
  merged_prs: Schema.optionalKey(Schema.Boolean),
  devtools: Schema.optionalKey(Schema.Boolean),
  packages: Schema.optionalKey(Schema.Boolean),
  runtimes: Schema.optionalKey(Schema.Boolean),
  models: Schema.optionalKey(Schema.Boolean),
});

export const DEFAULT_MEASURE_MAX_AGE_HOURS = 24;

export const DEFAULT_DISK_STRIP = true;

// What every driver shares; each driver's own settings are its section (below).
const globalFields = {
  session_dir: Schema.optionalKey(
    PathText.annotate(about("where run sessions live (the state folder)")),
  ),
  measure_max_age_hours: Schema.optionalKey(
    Hours.annotate(
      about(
        `the oldest measurement the Disk panel's Clean may start from (${DEFAULT_MEASURE_MAX_AGE_HOURS})`,
      ),
    ),
  ),
  ownership: Schema.optionalKey(
    OwnershipFile.annotate(
      about(
        'for a path two drivers claim equally strongly, the driver that handles it: `{"~/Library/Caches/x": "homebrew"}`',
      ),
    ),
  ),
  sources: Schema.optionalKey(
    SourcesFile.annotate(
      about("the daily switches: a driver by its id, or a category key (Drivers, below)"),
    ),
  ),
  disk_strip: Schema.optionalKey(
    Schema.Boolean.annotate(
      about(
        `the Disk panel's line in OpenCode's bottom bar: free space and what a cleanup could reclaim (${DEFAULT_DISK_STRIP})`,
      ),
    ),
  ),
};

export const globalKeys: ReadonlyArray<string> = Object.keys(globalFields);

type Sections = typeof sections;
type SectionField<K extends SectionKey> = Sections[K]["optional"] extends true
  ? Schema.optionalKey<Sections[K]["schema"]>
  : Sections[K]["schema"];

// Each driver's section as the manifest declares it (drivers/manifest.ts `sections`).
const sectionFields = Object.fromEntries(
  sectionKeys.map((key) => {
    const section = sections[key];
    const schema = section.schema.annotate(about(section.about));
    return [key, section.optional ? Schema.optionalKey(schema) : schema];
  }),
) as unknown as { readonly [K in SectionKey]: SectionField<K> };

export const ConfigFile = Schema.Struct({ ...globalFields, ...sectionFields });
export type ConfigFile = typeof ConfigFile.Type;

// Where each key of the flat config.json (before 2026-12-05) went: the old shape is refused, with
// this map in the message.
const MOVED: Readonly<Record<string, string>> = {
  scan_roots: "repos.roots",
  archive_roots: "repos.archive_roots",
  archive_dir: "repos.archive_dir",
  keep_repos: "repos.keep",
  delete_repos: "repos.delete",
  archive_days: "repos.archive_days",
  worktree_days: "repos.worktree_days",
  artifact_days: "repos.artifact_days",
  artifact_rules: "repos.artifact_rules",
  artifact_rules_disabled: "repos.artifact_rules_disabled",
  merged_prs: "repos.delete_remote_branches",
  keep_apps: "apps.keep",
  app_days: "apps.unused_days",
  docker_days: "docker.unused_days",
  simulator_days: "xcode.simulator_days",
  cloud_idle_days: "cloud.idle_days",
  downloads_installer_days: "downloads.installer_days",
  downloads_idle_days: "downloads.idle_days",
};

// Why `raw` is the flat config.json of before, naming where each of its keys went; null when it
// has none of them.
export const flatShapeRefusal = (raw: unknown): string | null => {
  if (typeof raw !== "object" || raw === null) return null;
  const old = Object.keys(raw).filter((key) => Object.hasOwn(MOVED, key));
  if (old.length === 0) return null;
  const moves = old.map((key) => `${key} → ${MOVED[key]}`).join(", ");
  return `config.json has the old flat shape; each driver has its own section now (README.md, Configuration): ${moves}`;
};

// The global `ignore` of before 2026-12-05, and where each of its lists went: an owner is kept by
// its driver's own `keep` (domain/keepList.ts).
const IGNORED_TO: Readonly<Record<string, SectionKey>> = { apps: "apps", repos: "repos" };

const sectionKeeping = (driver: string): SectionKey | null =>
  sectionKeys.find(
    (key) =>
      (sections[key] as { readonly keep?: { readonly driver: string } }).keep?.driver === driver,
  ) ?? null;

const stringsOf = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];

const ignoreOf = (raw: unknown): Readonly<Record<string, unknown>> | null => {
  if (typeof raw !== "object" || raw === null || !Object.hasOwn(raw, "ignore")) return null;
  const ignore = (raw as { readonly ignore: unknown }).ignore;
  return typeof ignore === "object" && ignore !== null ? (ignore as Record<string, unknown>) : {};
};

// Each entry of the old `ignore`, as the keep entry that replaces it: `{section, value}`, or the
// entry with no section to go to (an owner whose driver has no keep list).
const movedEntries = (ignore: Readonly<Record<string, unknown>>) => [
  ...Object.entries(IGNORED_TO).flatMap(([list, section]) =>
    stringsOf(ignore[list]).map((value) => ({
      section: section as SectionKey | null,
      value,
      was: value,
    })),
  ),
  ...stringsOf(ignore["owners"]).map((was) => {
    const slash = was.indexOf("/");
    return { section: sectionKeeping(was.slice(0, slash)), value: was.slice(slash + 1), was };
  }),
];

// Why `raw` is refused for its old global `ignore`, naming where each entry goes; null without it.
export const ignoreRefusal = (raw: unknown): string | null => {
  const ignore = ignoreOf(raw);
  if (ignore === null) return null;
  const moves = movedEntries(ignore).map(({ section, value, was }) =>
    section === null
      ? `${was} (its driver keeps nothing: drop it)`
      : `${was} → ${section}.keep "${value}"`,
  );
  const listed = moves.length === 0 ? "it is empty: remove it" : moves.join(", ");
  return `config.json has "ignore", which is gone: an owner is kept by its driver's own keep list (apps.keep, repos.keep, docker.keep; README.md, Configuration): ${listed}`;
};

// `raw` with its old global `ignore` moved into each driver's `keep` (an entry already there is not
// listed twice), and the entries no keep list can hold; `raw` itself without one.
export const withoutIgnore = (
  raw: unknown,
): { readonly file: unknown; readonly dropped: ReadonlyArray<string> } => {
  const ignore = ignoreOf(raw);
  if (ignore === null) return { file: raw, dropped: [] };
  const { ignore: _gone, ...rest } = raw as Record<string, unknown>;
  const file: Record<string, unknown> = { ...rest };
  const dropped: Array<string> = [];
  for (const { section, value, was } of movedEntries(ignore)) {
    if (section === null) {
      dropped.push(was);
      continue;
    }
    const before = (file[section] ?? {}) as Record<string, unknown>;
    const keep = stringsOf(before["keep"]);
    file[section] = { ...before, keep: keep.includes(value) ? keep : [...keep, value] };
  }
  return { file, dropped };
};

export interface Sources {
  readonly docker: boolean;
  readonly simulators: boolean;
  readonly caches: boolean;
  readonly mergedPrs: boolean;
  // Xcode's support files of devices no longer paired.
  readonly devtools: boolean;
  // Package stores pruned or emptied with their own tool.
  readonly packages: boolean;
  // Old runtime versions uninstalled with their version manager.
  readonly runtimes: boolean;
  // Local AI models removed with their runner.
  readonly models: boolean;
  // What config.json (or the run) says of a driver by its own key; a driver
  // not named follows the category switches above.
  readonly drivers: Partial<Readonly<Record<DriverSwitch, boolean>>>;
}

// What a config without these keys means. Sources whose implementation is not
// there yet are off until it is.
export const DEFAULT_SOURCES: Sources = {
  docker: false,
  simulators: false,
  caches: false,
  mergedPrs: true,
  devtools: false,
  packages: false,
  runtimes: false,
  models: false,
  drivers: {},
};

export const measureMaxAgeOf = (file: ConfigFile): number =>
  (file.measure_max_age_hours ?? DEFAULT_MEASURE_MAX_AGE_HOURS) * 3600;

export const sourcesOf = (file: ConfigFile): Sources => ({
  docker: file.sources?.docker ?? DEFAULT_SOURCES.docker,
  simulators: file.sources?.simulators ?? DEFAULT_SOURCES.simulators,
  caches: file.sources?.caches ?? DEFAULT_SOURCES.caches,
  mergedPrs: file.sources?.merged_prs ?? DEFAULT_SOURCES.mergedPrs,
  devtools: file.sources?.devtools ?? DEFAULT_SOURCES.devtools,
  packages: file.sources?.packages ?? DEFAULT_SOURCES.packages,
  runtimes: file.sources?.runtimes ?? DEFAULT_SOURCES.runtimes,
  models: file.sources?.models ?? DEFAULT_SOURCES.models,
  drivers: driversOf(file.sources),
});

// The category switches of config.json `sources`: what a driver without a
// key of its own follows (engine/switches.ts).
export const CategorySwitch = Schema.Literals([
  "docker",
  "simulators",
  "caches",
  "devtools",
  "packages",
  "runtimes",
  "models",
]);
export type CategorySwitch = typeof CategorySwitch.Type;
