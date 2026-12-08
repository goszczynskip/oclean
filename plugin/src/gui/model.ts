// config.json keeps folders in four lists; the editor shows one table, each folder with the rule its
// list stands for.
import type { AppView, Candidate, Config } from "../rpc.ts";

export type Rule = "archive" | "clean" | "trash" | "keep";

export const RULES: Record<Rule, { readonly label: string; readonly hint: string }> = {
  archive: {
    label: "Clean & archive",
    hint: "Scanned. Idle repositories are archived; the originals go to the Trash only with your consent.",
  },
  clean: {
    label: "Clean only",
    hint: "Scanned. Only rebuildable folders are removed and git gc runs; nothing is archived.",
  },
  trash: {
    label: "Trash when idle",
    hint: "Idle repositories here go to the Trash without an archive, with your consent.",
  },
  keep: { label: "Never touch", hint: "Never archived or trashed." },
};

// Scan roots are folders; the other two rules are globs over repositories.
export const FOLDER_RULES: ReadonlyArray<Rule> = ["archive", "clean", "trash", "keep"];
export const GLOB_RULES: ReadonlyArray<Rule> = ["trash", "keep"];

export interface FolderRow {
  readonly path: string;
  readonly rule: Rule;
}

export const isGlob = (path: string) => /[*?[{]/.test(path);

export const isPath = (path: string) => path.startsWith("/") || path.startsWith("~/");

export const rulesFor = (path: string) => (isGlob(path) ? GLOB_RULES : FOLDER_RULES);

// Every folder in the config, sorted by path so a folder's rules sit under it
// and a row keeps its place when its rule changes.
export const folderRows = (config: Config): ReadonlyArray<FolderRow> =>
  [
    ...config.repos.roots.map((path): FolderRow => ({
      path,
      rule: config.repos.archive_roots.includes(path) ? "archive" : "clean",
    })),
    ...config.repos.delete.paths.map((path): FolderRow => ({ path, rule: "trash" })),
    ...config.repos.keep.map((path): FolderRow => ({ path, rule: "keep" })),
  ].toSorted((a, b) => a.path.localeCompare(b.path) || a.rule.localeCompare(b.rule));

const added = (items: ReadonlyArray<string>, item: string) =>
  items.includes(item) ? items : [...items, item];

const removed = (items: ReadonlyArray<string>, item: string) =>
  items.filter((entry) => entry !== item);

type Repos = Config["repos"];

// The draft with its `repos` section changed.
export const withRepos = (config: Config, change: (repos: Repos) => Partial<Repos>): Config => ({
  ...config,
  repos: { ...config.repos, ...change(config.repos) },
});

const withDeletePaths = (config: Config, paths: ReadonlyArray<string>) =>
  withRepos(config, (repos) => ({ delete: { ...repos.delete, paths } }));

export const withoutRow = (config: Config, row: FolderRow): Config => {
  if (row.rule === "trash")
    return withDeletePaths(config, removed(config.repos.delete.paths, row.path));
  if (row.rule === "keep")
    return withRepos(config, (repos) => ({ keep: removed(repos.keep, row.path) }));
  return withRepos(config, (repos) => ({
    roots: removed(repos.roots, row.path),
    archive_roots: removed(repos.archive_roots, row.path),
  }));
};

export const withRow = (config: Config, row: FolderRow): Config => {
  const path = row.path.trim();
  if (!isPath(path) || !rulesFor(path).includes(row.rule)) return config;
  if (row.rule === "trash") return withDeletePaths(config, added(config.repos.delete.paths, path));
  if (row.rule === "keep") return withRepos(config, (repos) => ({ keep: added(repos.keep, path) }));
  return withRepos(config, (repos) => ({
    roots: added(repos.roots, path),
    archive_roots:
      row.rule === "archive"
        ? added(repos.archive_roots, path)
        : removed(repos.archive_roots, path),
  }));
};

export const withRule = (config: Config, row: FolderRow, rule: Rule): Config =>
  rulesFor(row.path).includes(rule)
    ? withRow(withoutRow(config, row), { path: row.path, rule })
    : config;

export const toTilde = (path: string, home: string) =>
  path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

const fromTilde = (path: string, home: string) =>
  path.startsWith("~/") ? `${home}${path.slice(1)}` : path;

export interface Found {
  readonly path: string;
  readonly repos: number;
  readonly idle: number;
  // A folder in the home directory, as opposed to one inside such a folder.
  readonly root: boolean;
}

export const foundFolders = (candidates: ReadonlyArray<Candidate>): ReadonlyArray<Found> =>
  candidates.flatMap((root) => [
    { path: root.path, repos: root.repos, idle: root.idle, root: true },
    ...root.folders.map((folder) => ({ ...folder, root: false })),
  ]);

// What discover found at a row's folder: the folder itself, or the one a
// `folder/**` glob covers.
export const foundAt = (
  path: string,
  found: ReadonlyArray<Found>,
  home: string,
): Found | undefined => {
  const folder = fromTilde(path.replace(/\/\*\*$/, ""), home);
  return found.find((entry) => entry.path === folder);
};

// Found folders not in the table yet, written as a new row would hold them:
// a home folder as a scan root, a folder inside one as a glob over its repos.
export const suggestions = (
  config: Config,
  found: ReadonlyArray<Found>,
  home: string,
): ReadonlyArray<FolderRow & { readonly label: string }> => {
  const taken = new Set(folderRows(config).map((row) => row.path));
  return found
    .map((entry) => {
      const path = toTilde(entry.path, home);
      const row: FolderRow = entry.root
        ? { path, rule: "archive" }
        : { path: `${path}/**`, rule: "trash" };
      return { ...row, label: `${row.path} (${entry.repos} repos, ${entry.idle} idle)` };
    })
    .filter((row) => !taken.has(row.path));
};

// apps.keep names apps by bundle id, exactly as the app declares it: case
// matters, and a display name is not one.
export const isConfigKeptApp = (config: Config, bundleId: string) =>
  config.apps.keep.includes(bundleId);

export const withConfigKeptApp = (config: Config, bundleId: string, kept: boolean): Config => {
  const others = removed(config.apps.keep, bundleId);
  return { ...config, apps: { ...config.apps, keep: kept ? [...others, bundleId] : others } };
};

// How the settings page keeps an app: in the draft's apps.keep (saved with
// the config), with a hold in the database (at once), or not at all. The
// draft decides for apps.keep, so an unsaved change shows as it will be.
export type AppKeep =
  | { readonly _tag: "Config" }
  | { readonly _tag: "Hold"; readonly until: number | null }
  | { readonly _tag: "None" };

export const appKeepOf = (config: Config, app: AppView): AppKeep => {
  if (isConfigKeptApp(config, app.bundleId)) return { _tag: "Config" };
  if (app.kept?._tag === "Hold") return { _tag: "Hold", until: app.kept.until };
  return { _tag: "None" };
};

// Unused and kept apps, unless all are asked for.
export const shownApps = (config: Config, apps: ReadonlyArray<AppView>, all: boolean) =>
  all ? apps : apps.filter((app) => app.unused || appKeepOf(config, app)._tag !== "None");

// Bundle ids in apps.keep that match no installed app.
export const keptElsewhere = (config: Config, apps: ReadonlyArray<AppView>) =>
  config.apps.keep.filter((bundleId) => !apps.some((app) => app.bundleId === bundleId));

// The first config, from the home folders the owner picked in setup. The
// OpenCode worktree folder is only cleaned: its worktrees belong to sessions.
export const firstConfig = (picked: ReadonlyArray<FolderRow>): Config =>
  picked.reduce((config, row) => withRow(config, row), DEFAULT_CONFIG);

export const DEFAULT_CONFIG: Config = {
  session_dir: "~/.local/state/mac-cleanup",
  repos: {
    roots: [],
    archive_roots: [],
    archive_dir: "~/Archive/repos",
    keep: [],
    delete: { paths: [], names: ["test-*", "*-test"] },
    archive_days: 90,
    worktree_days: 30,
    artifact_days: 30,
  },
  apps: { keep: [], unused_days: 90 },
};
