// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Match, Schema } from "effect";
import { type ConfigFile, sourcesOf } from "./configFile.ts";
import { driverSwitches, isDriverSwitch } from "./driverSwitches.ts";
import { DEFAULT_CLOUD_IDLE_DAYS } from "../engine/drivers/cloud/section.ts";
import { DEFAULT_DOCKER_DAYS } from "../engine/drivers/docker/section.ts";
import {
  DEFAULT_DOWNLOADS_IDLE_DAYS,
  DEFAULT_DOWNLOADS_INSTALLER_DAYS,
} from "../engine/drivers/downloads/section.ts";
import { artifactRuleText, DEFAULT_DELETE_REMOTE } from "../engine/drivers/repos/section.ts";
import { DEFAULT_SIMULATOR_DAYS } from "../engine/drivers/xcode/section.ts";
import { driverOn } from "../engine/switches.ts";

// Each field as config.json writes it, a section's as `<section>.<key>`; what a left-out key
// means compares as that key: a missing key and its default agree.
type Read<A> = (file: ConfigFile) => A;

const thresholdReads = {
  "repos.artifact_days": (file) => file.repos.artifact_days,
  "repos.archive_days": (file) => file.repos.archive_days,
  "repos.worktree_days": (file) => file.repos.worktree_days,
  "apps.unused_days": (file) => file.apps.unused_days,
  "docker.unused_days": (file) => file.docker?.unused_days ?? DEFAULT_DOCKER_DAYS,
  "xcode.simulator_days": (file) => file.xcode?.simulator_days ?? DEFAULT_SIMULATOR_DAYS,
  "cloud.idle_days": (file) => file.cloud?.idle_days ?? DEFAULT_CLOUD_IDLE_DAYS,
  "downloads.installer_days": (file) =>
    file.downloads?.installer_days ?? DEFAULT_DOWNLOADS_INSTALLER_DAYS,
  "downloads.idle_days": (file) => file.downloads?.idle_days ?? DEFAULT_DOWNLOADS_IDLE_DAYS,
} as const satisfies Readonly<Record<string, Read<number>>>;

const pathReads = {
  "repos.archive_dir": (file) => file.repos.archive_dir,
  session_dir: (file) => file.session_dir ?? null,
} as const satisfies Readonly<Record<string, Read<string | null>>>;

const listReads = {
  "repos.roots": (file) => file.repos.roots,
  "repos.archive_roots": (file) => file.repos.archive_roots,
  "repos.keep": (file) => file.repos.keep,
  "repos.delete.paths": (file) => file.repos.delete.paths,
  "repos.delete.names": (file) => file.repos.delete.names,
  "repos.artifact_rules": (file) =>
    (file.repos.artifact_rules ?? []).map((rule) => artifactRuleText(rule)),
  "repos.artifact_rules_disabled": (file) => file.repos.artifact_rules_disabled ?? [],
  "apps.keep": (file) => file.apps.keep,
  "docker.keep": (file) => file.docker?.keep ?? [],
} as const satisfies Readonly<Record<string, Read<ReadonlyArray<string>>>>;

type ThresholdField = keyof typeof thresholdReads;
type PathField = keyof typeof pathReads;
type ListField = keyof typeof listReads;

const keysOf = <K extends string>(record: Readonly<Record<K, unknown>>) =>
  Object.keys(record) as [K, ...Array<K>];

const ThresholdField = Schema.Literals(keysOf(thresholdReads));
const PathField = Schema.Literals(keysOf(pathReads));
const ListField = Schema.Literals(keysOf(listReads));

// Switches compare what they mean: a missing key and its default agree. A
// driver's (`sources.<driver>`) compares whether its actions are planned,
// by its own key or its category's.
const driverFields = driverSwitches
  .filter((driver) => driver !== "docker")
  .map((driver) => `sources.${driver}` as const);

const SwitchField = Schema.Literals([
  "sources.docker",
  "sources.simulators",
  "sources.caches",
  "sources.merged_prs",
  "repos.delete_remote_branches",
  ...driverFields,
]);

export const ConfigChange = Schema.Union([
  Schema.TaggedStruct("ThresholdChanged", {
    field: ThresholdField,
    from: Schema.Int,
    to: Schema.Int,
  }),
  Schema.TaggedStruct("PathChanged", {
    field: PathField,
    from: Schema.NullOr(Schema.String),
    to: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("ListChanged", {
    field: ListField,
    added: Schema.Array(Schema.String),
    removed: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("SwitchChanged", {
    field: SwitchField,
    from: Schema.Boolean,
    to: Schema.Boolean,
  }),
  // The driver the owner chose for a contested path; null for none.
  Schema.TaggedStruct("OwnershipChanged", {
    path: Schema.String,
    from: Schema.NullOr(Schema.String),
    to: Schema.NullOr(Schema.String),
  }),
]);
export type ConfigChange = typeof ConfigChange.Type;

type SwitchField = typeof SwitchField.Type;

const thresholds = ThresholdField.literals;
const pathFields = PathField.literals;
const listFields = ListField.literals;
const switchFields = SwitchField.literals;

const driverOf = (field: SwitchField) => {
  const name = field.slice("sources.".length);
  return field !== "sources.docker" && isDriverSwitch(name) ? name : null;
};

const switchOf = (file: ConfigFile, field: SwitchField): boolean => {
  if (field === "repos.delete_remote_branches")
    return file.repos.delete_remote_branches ?? DEFAULT_DELETE_REMOTE;
  const sources = sourcesOf(file);
  const driver = driverOf(field);
  if (driver !== null) return driverOn(sources, driver);
  if (field === "sources.docker") return sources.docker;
  if (field === "sources.simulators") return sources.simulators;
  if (field === "sources.caches") return sources.caches;
  return sources.mergedPrs;
};

const pathOf = (file: ConfigFile, field: PathField): string | null => pathReads[field](file);

const listOf = (file: ConfigFile, field: ListField): ReadonlyArray<string> =>
  listReads[field](file);

const thresholdOf = (file: ConfigFile, field: ThresholdField): number =>
  thresholdReads[field](file);

const thresholdChange = (planned: ConfigFile, current: ConfigFile) => (field: ThresholdField) => {
  const from = thresholdOf(planned, field);
  const to = thresholdOf(current, field);
  return from === to ? [] : [{ _tag: "ThresholdChanged" as const, field, from, to }];
};

const pathChange = (planned: ConfigFile, current: ConfigFile) => (field: PathField) => {
  const from = pathOf(planned, field);
  const to = pathOf(current, field);
  return from === to ? [] : [{ _tag: "PathChanged" as const, field, from, to }];
};

const listChange = (planned: ConfigFile, current: ConfigFile) => (field: ListField) => {
  const before = listOf(planned, field);
  const after = listOf(current, field);
  const added = after.filter((entry) => !before.includes(entry));
  const removed = before.filter((entry) => !after.includes(entry));
  return added.length === 0 && removed.length === 0
    ? []
    : [{ _tag: "ListChanged" as const, field, added, removed }];
};

const switchChange = (planned: ConfigFile, current: ConfigFile) => (field: SwitchField) => {
  const from = switchOf(planned, field);
  const to = switchOf(current, field);
  return from === to ? [] : [{ _tag: "SwitchChanged" as const, field, from, to }];
};

const ownershipChanges = (planned: ConfigFile, current: ConfigFile) => {
  const before: Readonly<Record<string, string>> = planned.ownership ?? {};
  const after: Readonly<Record<string, string>> = current.ownership ?? {};
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].toSorted();
  return paths.flatMap((path) => {
    const from = before[path] ?? null;
    const to = after[path] ?? null;
    return from === to ? [] : [{ _tag: "OwnershipChanged" as const, path, from, to }];
  });
};

// Every field of `current` that differs from `planned`; empty when they agree.
// The order of a list does not matter, only what is in it.
export const configDiff = (
  planned: ConfigFile,
  current: ConfigFile,
): ReadonlyArray<ConfigChange> => [
  ...thresholds.flatMap(thresholdChange(planned, current)),
  ...pathFields.flatMap(pathChange(planned, current)),
  ...listFields.flatMap(listChange(planned, current)),
  ...switchFields.flatMap(switchChange(planned, current)),
  ...ownershipChanges(planned, current),
];

const listText = (added: ReadonlyArray<string>, removed: ReadonlyArray<string>) =>
  [...added.map((entry) => `+${entry}`), ...removed.map((entry) => `-${entry}`)].join(", ");

// One change as a line: `repos.archive_days: 90 -> 60`, `apps.keep: +com.figma.Desktop`.
export const formatConfigChange = (change: ConfigChange): string =>
  Match.valueTags(change, {
    ThresholdChanged: ({ field, from, to }) => `${field}: ${from} -> ${to}`,
    PathChanged: ({ field, from, to }) =>
      `${field}: ${from ?? "(default)"} -> ${to ?? "(default)"}`,
    ListChanged: ({ field, added, removed }) => `${field}: ${listText(added, removed)}`,
    SwitchChanged: ({ field, from, to }) => `${field}: ${from} -> ${to}`,
    OwnershipChanged: ({ path, from, to }) =>
      `ownership ${path}: ${from ?? "(undecided)"} -> ${to ?? "(undecided)"}`,
  });
