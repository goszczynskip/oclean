// config.json as the run loads it (laws CF1–CF5): on generated files of one section per driver
// (every optional key and section present or left out, paths with `~/`, `.`, `..`, doubled and
// trailing slashes, globs, the home folder written out), loadConfig gives each day count in the
// unit its reader takes, each left-out key the default the README's Configuration table names,
// every path absolute and normalised, and what is not a path as the file says it; it refuses two
// entries of one list (or two `ownership` keys) naming one folder, naming both, refuses the
// flat file of before, naming where each of its keys went, and refuses the global `ignore` of
// before, naming the keep list each of its entries goes to.
import { array, boolean, constant, constantFrom, integer, record } from "fast-check";
import { Result } from "effect";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { loadConfig } from "../../src/domain/config.ts";
import { driverSwitches } from "../../src/domain/driverSwitches.ts";
import { AbsolutePath } from "../../src/domain/primitives.ts";

const HOME = "/Users/o";
const DAY = 86_400;

const days = integer({ min: 1, max: 3650 });

// A path as config.json may write it: from the home folder (as `~/` or written out), the root or
// a volume, with names, `.`, `..`, empty segments (a doubled slash), globs and a trailing slash.
const pathArb = record({
  start: constantFrom("~/", `${HOME}/`, "/", "/Volumes/x/"),
  names: array(constantFrom("a", "b c", ".", "..", "", "*", "**"), {
    maxLength: 4,
  }),
  trailing: boolean(),
});
type PathPlan = {
  readonly start: string;
  readonly names: ReadonlyArray<string>;
  readonly trailing: boolean;
};

const bundleId = constantFrom("com.example.app", "org.x.Y", "io.a-b.c_d");
const folderName = constantFrom("zig-cache", "out", ".build");
const switches = driverSwitches.slice(0, 2);

// The keys of the flat file of before, and where each went (owner decision 2026-12-05).
const MOVED: Readonly<Record<string, readonly [string, unknown]>> = {
  scan_roots: ["repos.roots", ["~/w"]],
  keep_apps: ["apps.keep", []],
  app_days: ["apps.unused_days", 90],
  docker_days: ["docker.unused_days", 30],
  merged_prs: ["repos.delete_remote_branches", { delete_remote: true }],
  downloads_idle_days: ["downloads.idle_days", 30],
};

const optionalSection = (fields: Readonly<Record<string, typeof days>>) =>
  record(fields, { requiredKeys: [] });

const historyArb = record(
  {
    repos: record(
      {
        roots: array(pathArb, { minLength: 1, maxLength: 3 }),
        archive_roots: array(pathArb, { maxLength: 2 }),
        archive_dir: pathArb,
        keep: array(pathArb, { maxLength: 2 }),
        delete: record({
          paths: array(pathArb, { maxLength: 2 }),
          names: array(constantFrom("tmp-*", "scratch"), { maxLength: 2 }),
        }),
        archive_days: days,
        worktree_days: days,
        artifact_days: days,
        delete_remote_branches: boolean(),
        artifact_rules: array(
          record({
            name: folderName,
            when: record({ indicator: constant(true) }),
          }),
          { maxLength: 2 },
        ),
        artifact_rules_disabled: array(folderName, { maxLength: 2 }),
      },
      {
        requiredKeys: [
          "roots",
          "archive_roots",
          "archive_dir",
          "keep",
          "delete",
          "archive_days",
          "worktree_days",
          "artifact_days",
        ],
      },
    ),
    apps: record({
      keep: array(bundleId, { maxLength: 2 }),
      unused_days: days,
    }),
    docker: record(
      {
        unused_days: days,
        keep: array(constantFrom("desktop", "colima:default"), { maxLength: 2 }),
      },
      { requiredKeys: [] },
    ),
    xcode: optionalSection({ simulator_days: days }),
    cloud: optionalSection({ idle_days: days }),
    downloads: optionalSection({ installer_days: days, idle_days: days }),
    session_dir: pathArb,
    ownership: array(
      record({
        path: pathArb,
        driver: constantFrom("homebrew", "devToolData"),
      }),
      {
        maxLength: 3,
      },
    ),
    sources: record(
      {
        docker: boolean(),
        caches: boolean(),
        merged_prs: boolean(),
        models: boolean(),
        ...Object.fromEntries(switches.map((driver) => [driver, boolean()])),
      },
      { requiredKeys: [] },
    ),
    // Mostly left out: the global `ignore` of before (owner decision 2026-12-05: one keep list).
    ignore: record({
      on: constantFrom(false, false, false, false, true),
      apps: array(bundleId, { maxLength: 2 }),
      repos: array(constantFrom("~/w", "/x/y"), { maxLength: 2 }),
      owners: array(constantFrom("docker/desktop", "homebrew/x", "repos//r"), { maxLength: 2 }),
    }),
    // Mostly off: keys of the flat file of before, beside the sections.
    flat: record({
      on: constantFrom(false, false, false, false, false, true),
      keys: array(constantFrom(...Object.keys(MOVED)), {
        minLength: 1,
        maxLength: 2,
      }),
    }),
  },
  { requiredKeys: ["repos", "apps", "flat", "ignore"] },
);

type Plan = Record<string, unknown>;
type File = Record<string, unknown>;

interface OldIgnore {
  readonly apps: ReadonlyArray<string>;
  readonly repos: ReadonlyArray<string>;
  readonly owners: ReadonlyArray<string>;
}

// The old `ignore` a history writes: none unless it turns it on.
const ignoreOf = (ignore: unknown): OldIgnore | null => {
  if (ignore === undefined) return null;
  const { on, ...lists } = ignore as OldIgnore & { on: boolean };
  return on ? lists : null;
};

// Where each entry of the old `ignore` goes (domain/keepList.ts): an app to apps.keep, a repository
// to repos.keep, an owner by its driver's keep list, or nowhere (its driver keeps nothing).
const KEEPS: Readonly<Record<string, string>> = {
  docker: "docker",
  repos: "repos",
  appFootprint: "apps",
};
const ignoreMoves = (ignore: OldIgnore): ReadonlyArray<string> => [
  ...ignore.apps.map(() => "apps.keep"),
  ...ignore.repos.map(() => "repos.keep"),
  ...ignore.owners.map((owner) => {
    const section = KEEPS[owner.slice(0, owner.indexOf("/"))];
    return section === undefined
      ? `${owner} (its driver keeps nothing`
      : `${owner} → ${section}.keep`;
  }),
];

// The flat keys a history writes: none unless it turns them on.
const flatKeys = (flat: unknown): ReadonlyArray<string> => {
  const { on, keys } = flat as { on: boolean; keys: ReadonlyArray<string> };
  return on ? keys : [];
};

const textOf = (path: PathPlan) =>
  `${path.start}${path.names.join("/")}${path.trailing ? "/" : ""}`;

const isPathPlan = (value: unknown): value is PathPlan =>
  typeof value === "object" && value !== null && "start" in value && "names" in value;

// The history written as config.json writes it: each path as its text, the ownership as an
// object (JSON holds a key once: a path written twice alike is one key, its last driver), and
// each flat key of before beside the sections.
const fileOf = (plan: Plan): File => {
  const written = (value: unknown): unknown => {
    if (isPathPlan(value)) return textOf(value);
    if (Array.isArray(value)) return value.map((inner) => written(inner));
    if (typeof value === "object" && value !== null)
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, written(inner)]));
    return value;
  };
  const { flat, ignore, ...rest } = plan;
  const file = written(rest) as File;
  const ownership = file["ownership"] as
    | ReadonlyArray<{ path: string; driver: string }>
    | undefined;
  const old = Object.fromEntries(flatKeys(flat).map((key) => [key, MOVED[key]?.[1]]));
  return {
    ...file,
    ...(ownership === undefined
      ? {}
      : {
          ownership: Object.fromEntries(ownership.map((one) => [one.path, one.driver])),
        }),
    ...old,
    ...(ignoreOf(ignore) === null ? {} : { ignore: ignoreOf(ignore) }),
  };
};

const byText = (a: unknown, b: unknown) => String(a).localeCompare(String(b));

const drive = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const loaded = loadConfig(fileOf(plan), AbsolutePath.make(HOME));
  if (Result.isFailure(loaded)) {
    observe("refused", loaded.failure);
    return;
  }
  const { config } = loaded.success;
  observe("ages", {
    artifactAge: config.repos.artifactAge,
    archiveAge: config.repos.archiveAge,
    worktreeAge: config.repos.worktreeAge,
    appAge: config.apps.unusedAge,
    simulatorAge: config.xcode.simulatorAge,
    dockerDays: config.docker.unusedDays,
    cloudIdleDays: config.cloud.idleDays,
    downloadsInstallerDays: config.downloads.installerDays,
    downloadsIdleDays: config.downloads.idleDays,
  });
  observe("paths", {
    roots: config.repos.roots,
    archiveRoots: config.repos.archiveRoots,
    archiveDir: config.repos.archiveDir,
    sessionDir: config.sessionDir,
    keep: config.repos.keep,
    deletePaths: config.repos.deletePaths,
    ownership: [...config.ownership].toSorted(byText),
  });
  observe("as written", {
    keepApps: config.apps.keep,
    deleteNames: config.repos.deleteNames,
    keepDocker: config.docker.keep,
    artifactRules: config.repos.artifactRules,
    artifactRulesDisabled: config.repos.artifactRulesDisabled,
    sources: config.sources,
    deleteRemoteBranches: config.repos.deleteRemoteBranches,
  });
};

// ---- the model ------------------------------------------------------------------------

// A path of the file as the run uses it: `~/` is the home folder, then each
// `.` and empty segment is dropped and each `..` goes up (never above the
// root), with no trailing slash.
const resolved = (text: string) => {
  const full = text.startsWith("~/") ? `${HOME}/${text.slice(2)}` : text;
  const names: Array<string> = [];
  for (const segment of full.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") names.pop();
    else names.push(segment);
  }
  return `/${names.join("/")}`;
};

const listOf = (value: unknown): ReadonlyArray<string> => (value ?? []) as ReadonlyArray<string>;
const fieldOf = (value: unknown, key: string): unknown =>
  (value as Record<string, unknown> | undefined)?.[key];
const daysOr = (value: unknown, fallback: number) => (value as number | undefined) ?? fallback;

// The README's Configuration table: the defaults of the optional day counts.
const ages = (file: File) => ({
  artifactAge: (fieldOf(file["repos"], "artifact_days") as number) * DAY,
  archiveAge: (fieldOf(file["repos"], "archive_days") as number) * DAY,
  worktreeAge: (fieldOf(file["repos"], "worktree_days") as number) * DAY,
  appAge: (fieldOf(file["apps"], "unused_days") as number) * DAY,
  simulatorAge: daysOr(fieldOf(file["xcode"], "simulator_days"), 90) * DAY,
  dockerDays: daysOr(fieldOf(file["docker"], "unused_days"), 30),
  cloudIdleDays: daysOr(fieldOf(file["cloud"], "idle_days"), 90),
  downloadsInstallerDays: daysOr(fieldOf(file["downloads"], "installer_days"), 7),
  downloadsIdleDays: daysOr(fieldOf(file["downloads"], "idle_days"), 30),
});

const ownershipOf = (file: File) =>
  Object.entries((file["ownership"] ?? {}) as Record<string, string>)
    .map(([path, driver]) => [resolved(path), driver])
    .toSorted(byText);

const paths = (file: File) => {
  const repos = file["repos"];
  return {
    roots: listOf(fieldOf(repos, "roots")).map((one) => resolved(one)),
    archiveRoots: listOf(fieldOf(repos, "archive_roots")).map((one) => resolved(one)),
    archiveDir: resolved(fieldOf(repos, "archive_dir") as string),
    sessionDir: resolved(
      (file["session_dir"] as string | undefined) ?? "~/.local/state/mac-cleanup",
    ),
    keep: listOf(fieldOf(repos, "keep")).map((one) => resolved(one)),
    deletePaths: listOf(fieldOf(fieldOf(repos, "delete"), "paths")).map((one) => resolved(one)),
    ownership: ownershipOf(file),
  };
};

// What a config without `sources` means (configFile.ts DEFAULT_SOURCES: only
// merged pull requests are on), and every driver it names by its id (a
// category key that is also a driver's id, `models`, names both), as it says.
const sourcesOf = (file: File) => {
  const said = (key: string, fallback: boolean) =>
    (fieldOf(file["sources"], key) as boolean | undefined) ?? fallback;
  return {
    docker: said("docker", false),
    simulators: false,
    caches: said("caches", false),
    mergedPrs: said("merged_prs", true),
    devtools: false,
    packages: false,
    runtimes: false,
    models: said("models", false),
    drivers: Object.fromEntries(
      driverSwitches.flatMap((driver) => {
        const on = fieldOf(file["sources"], driver);
        return on === undefined ? [] : [[driver, on]];
      }),
    ),
  };
};

const asWritten = (file: File) => ({
  keepApps: listOf(fieldOf(file["apps"], "keep")),
  deleteNames: listOf(fieldOf(fieldOf(file["repos"], "delete"), "names")),
  keepDocker: listOf(fieldOf(file["docker"], "keep")),
  artifactRules: fieldOf(file["repos"], "artifact_rules") ?? [],
  artifactRulesDisabled: fieldOf(file["repos"], "artifact_rules_disabled") ?? [],
  sources: sourcesOf(file),
  // The README's table: delete_remote_branches is true when left out.
  deleteRemoteBranches: (fieldOf(file["repos"], "delete_remote_branches") as boolean) ?? true,
});

// Each list of folders, by its name in the file: no two of its entries may name one folder.
const folderLists = (file: File): ReadonlyArray<readonly [string, ReadonlyArray<string>]> => {
  const repos = file["repos"];
  return [
    ["repos.roots", listOf(fieldOf(repos, "roots"))],
    ["repos.archive_roots", listOf(fieldOf(repos, "archive_roots"))],
    ["repos.keep", listOf(fieldOf(repos, "keep"))],
    ["repos.delete.paths", listOf(fieldOf(fieldOf(repos, "delete"), "paths"))],
    ["ownership", Object.keys(file["ownership"] ?? {})],
  ];
};

// What a refusal must name: per list with two entries naming one folder, the list and both
// entries (the first and each later one); for the flat file, each old key and where it went.
// Empty when the file is to load.
const owedRefusal = (plan: Plan, file: File): ReadonlyArray<string> => {
  const flat = flatKeys(plan["flat"]);
  if (flat.length > 0)
    return [...new Set(flat)].flatMap((key) => [key, MOVED[key]?.[0] ?? ""]).toSorted(byText);
  const ignore = ignoreOf(plan["ignore"]);
  if (ignore !== null) return ['"ignore"', ...new Set(ignoreMoves(ignore))].toSorted(byText);
  return folderLists(file)
    .flatMap(([list, entries]) =>
      entries.flatMap((entry, index) => {
        const first = entries.findIndex((other) => resolved(other) === resolved(entry));
        const earlier = entries[first] ?? "";
        return first < index ? [list, `"${earlier}"`, `"${entry}"`] : [];
      }),
    )
    .toSorted(byText);
};

const LAWS: Readonly<Record<string, readonly [string, (file: File) => unknown]>> = {
  ages: [
    "CF1 every day count is in the unit its reader takes (an age in seconds; Docker's, the cloud's and the downloads' in days), a left-out one its default",
    ages,
  ],
  paths: [
    "CF2 every path the file names (repos' roots, folders and globs, ownership's paths) is absolute and normalised, `~/` the home folder, a left-out session_dir the state folder",
    paths,
  ],
  "as written": [
    "CF3 what is not a path (bundle ids, docker.keep's owner keys, names, rules, switches) is as the file says, a left-out key its default",
    asWritten,
  ],
};

const REFUSAL_LAW =
  "CF4 two entries of one list of a section, or two ownership keys, naming one folder are refused, the refusal naming the list and both entries; a file naming each folder once per list loads. CF5 the flat file of before is refused, naming each of its keys and where it went. CF6 a file with the global `ignore` of before is refused, naming the keep list (apps.keep, repos.keep, docker.keep) each of its entries goes to, or that its driver keeps nothing";

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const file = fileOf(plan);
  const owed = owedRefusal(plan, file);
  const refusal = observations.find((one) => one.checkpoint === "refused");
  if (owed.length > 0 || refusal !== undefined) {
    const message = typeof refusal?.value === "string" ? refusal.value : "";
    const named = owed.filter((part) => message.includes(part));
    return (
      differs(
        "refused",
        REFUSAL_LAW,
        { refused: refusal !== undefined, named },
        { refused: owed.length > 0, named: owed },
      ) ?? pass
    );
  }
  for (const { checkpoint, value } of observations) {
    const law = LAWS[checkpoint];
    if (law === undefined) continue;
    const verdict = differs(checkpoint, law[0], value, law[1](file));
    if (verdict !== undefined) return verdict;
  }
  return pass;
};

const path = (start: string, trailing: boolean, ...names: Array<string>): PathPlan => ({
  start,
  names,
  trailing,
});

const MINIMAL: Plan = {
  repos: {
    roots: [path("~/", false)],
    archive_roots: [],
    archive_dir: path("~/", true, "a"),
    keep: [],
    delete: { paths: [], names: [] },
    archive_days: 2,
    worktree_days: 3,
    artifact_days: 1,
  },
  apps: { keep: [], unused_days: 4 },
  flat: { on: false, keys: ["scan_roots"] },
  ignore: { on: false, apps: [], repos: [], owners: [] },
};

const withRepos = (repos: Record<string, unknown>): Plan => ({
  ...MINIMAL,
  repos: { ...(MINIMAL["repos"] as object), ...repos },
});

oracleProperty<Plan, null>({
  id: "config",
  law: {
    statement:
      "For every config.json of one section per driver the schema accepts, loadConfig gives repos' artifact_days, archive_days and worktree_days, apps.unused_days and xcode.simulator_days as ages in seconds and docker.unused_days, cloud.idle_days and the downloads' days in days, a left-out one its default (CF1); every path the file names, repos' roots, archive_roots, archive_dir, keep and delete.paths, session_dir (left out: ~/.local/state/mac-cleanup), ownership's keys, absolute and normalised with `~/` the home folder (CF2); apps.keep, docker.keep, repos.delete.names, the artifact rules, sources and repos.delete_remote_branches as the file says them, a left-out key its default (CF3); two entries of one list of a section, or two ownership keys, naming one folder once `~/`, `.`, `..` and slashes are resolved are refused, naming the list and both entries (CF4); a file with a key of the flat shape of before is refused, naming each such key and where it went (CF5); a file with the global `ignore` of before is refused, naming the keep list each of its entries goes to (CF6)",
    authority:
      "owner decision 2026-12-05 (config.json in one section per driver, the manifest declaring each; one keep list per driver, the global `ignore` gone, refused pointing to <driver>.keep; two entries of one section naming one folder, and two ownership keys naming one, are refused with a message naming both; the flat shape is refused with a message pointing to the new one; no backward compatibility); README.md's generated Configuration table (scripts/docs.ts from the manifest's sections and src/domain/configFile.ts: docker 30, simulators 90, cloud 90, installers 7, downloads 30 days, delete_remote_branches true; DEFAULT_SOURCES: only merged pull requests on); src/domain/primitives.ts AbsolutePath (absolute, normalised, no trailing slash)",
    limits:
      "One home folder; paths of up to four segments; two of the drivers' sources switches and four category keys; artifact rules of one shape (their meaning is the artifacts' tests); measure_max_age_hours is read elsewhere; six of the flat keys of before; two ownership keys spelled alike are one JSON key (JSON.parse keeps the last), so they are not seen as two; what the schema refuses otherwise is configFile's (tests/config-*.test.ts)",
  },
  owns: [
    "src/domain/config.ts#loadConfig",
    "src/domain/config.ts#refusedEntries",
    "src/domain/config.ts#resolveConfig",
    "src/domain/config.ts#expand",
    "src/domain/config.ts#expandTilde",
    "src/domain/configFile.ts#flatShapeRefusal",
    "src/domain/configFile.ts#ignoreRefusal",
  ],
  histories: {
    arbitrary: historyArb,
    runs: 300,
    fixedSeeds: [1, 2],
    fixed: [
      { name: "every optional key left out", history: MINIMAL },
      {
        name: "every optional key, paths that climb and trail",
        history: {
          ...withRepos({ delete_remote_branches: false }),
          docker: { unused_days: 5, keep: ["desktop"] },
          xcode: { simulator_days: 6 },
          cloud: { idle_days: 7 },
          downloads: { installer_days: 8, idle_days: 9 },
          session_dir: path("~/", true, "a", "", "..", "b c"),
          ownership: [
            { path: path("/", true, "a", ".."), driver: "homebrew" },
            { path: path("/", false, "b c"), driver: "devToolData" },
          ],
          sources: { docker: true, merged_prs: false },
        },
      },
      {
        name: "two ownership keys naming the root (`/a/../` and `/`)",
        history: {
          ...MINIMAL,
          ownership: [
            { path: path("/", true, "a", ".."), driver: "homebrew" },
            { path: path("/", false), driver: "devToolData" },
          ],
        },
      },
      {
        name: "a root written with ~/ and with the home folder",
        history: withRepos({
          roots: [path("~/", false, "a"), path(`${HOME}/`, true, "a")],
        }),
      },
      {
        name: "the global ignore of before, an owner of a driver that keeps nothing among them",
        history: {
          ...MINIMAL,
          ignore: {
            on: true,
            apps: ["com.example.app"],
            repos: ["~/w"],
            owners: ["docker/desktop", "homebrew/x"],
          },
        },
      },
      {
        name: "the flat file of before",
        history: {
          ...MINIMAL,
          flat: { on: true, keys: ["scan_roots", "app_days"] },
        },
      },
    ],
  },
  model: () => null,
  driver: recording(drive),
  check: (history, observations) => thrownVerdict(observations) ?? check(history, observations),
});
