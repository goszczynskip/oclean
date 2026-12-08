// The live machine's side of Places (Places.ts): the mount table as this run reads it, once, and
// the file system's calls. Nothing here decides anything (domain/medium.ts does).
import { execFile } from "node:child_process";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { MountEntry, MountTable } from "../domain/medium.ts";
import { firmlinksOf, mountLineCandidates, procMounts } from "../domain/mountLines.ts";
import { AbsolutePath } from "../domain/primitives.ts";

export interface FileStat {
  readonly kind: "file" | "directory" | "symlink" | "other";
  readonly size: number;
  readonly blocks: number;
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly atimeMs: number;
}

export interface DirEntry {
  readonly name: string;
  readonly folder: boolean;
}

// The file system as it is: each call may throw (with or without the path) or never answer.
export interface FolderPort {
  readonly table: () => Promise<MountTable>;
  readonly list: (dir: string) => Promise<ReadonlyArray<DirEntry>>;
  // lstat: a link is itself.
  readonly stat: (path: string) => Promise<FileStat>;
  readonly realPath: (path: string) => Promise<string>;
  readonly readText: (path: string) => Promise<string>;
}

// What a call that ran out of its medium's time rejects with.
export const TIME_LIMIT = "OCLEAN_TIME_LIMIT";

export const within = <A>(call: () => Promise<A>, ms: number): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error("no answer"), { code: TIME_LIMIT })),
      ms,
    );
  });
  return Promise.race([call(), late]).finally(() => clearTimeout(timer));
};

const run = promisify(execFile);
const TABLE_MS = 10_000;

const statOf = (path: string): Promise<FileStat> =>
  lstat(path).then((stats) => ({
    kind: stats.isSymbolicLink()
      ? "symlink"
      : stats.isDirectory()
        ? "directory"
        : stats.isFile()
          ? "file"
          : "other",
    size: stats.size,
    blocks: stats.blocks,
    dev: stats.dev,
    ino: stats.ino,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    atimeMs: stats.atimeMs,
  }));

const devOf = (path: string) =>
  within(() => lstat(path).then((stats) => stats.dev), 2_000).catch(() => null);

// Of the ways a `mount` line splits, the one whose path is a mount point (another device than its
// parent) wins, else the first. Only a local mount is looked at: a network one may not answer.
export const pickMount = async (
  candidates: ReadonlyArray<MountEntry>,
  deviceOf: (path: string) => Promise<number | null> = devOf,
) => {
  if (candidates.length < 2) return candidates[0] ?? null;
  for (const candidate of candidates.filter((one) => one.flags.includes("local"))) {
    const [own, parent] = await Promise.all([
      deviceOf(candidate.path),
      deviceOf(dirname(candidate.path)),
    ]);
    if (own !== null && parent !== null && own !== parent) return candidate;
  }
  return candidates[0] ?? null;
};

const darwinMounts = async () => {
  const { stdout } = await run("/sbin/mount", [], { timeout: TABLE_MS });
  const lines = stdout.split("\n").filter((line) => line.trim() !== "");
  const picked = await Promise.all(lines.map((line) => pickMount(mountLineCandidates(line))));
  return picked.filter((one) => one !== null);
};

const linuxMounts = async () => procMounts(await readFile("/proc/self/mounts", "utf8"));

// The root's links: /var → /private/var.
const rootAliases = async () => {
  const names = await readdir("/").catch((): Array<string> => []);
  const links = await Promise.all(
    names.map(async (name) => {
      const path = join("/", name);
      const target = await readlink(path).catch(() => null);
      return target === null
        ? []
        : [[AbsolutePath.make(path), AbsolutePath.make(resolve("/", target))] as const];
    }),
  );
  return new Map(links.flat());
};

// Desktop and Documents are iCloud's when its Drive links to them.
const icloudLinked = async (home: string) => {
  const drive = join(home, "Library/Mobile Documents/com~apple~CloudDocs");
  const linked = await Promise.all(
    ["Desktop", "Documents"].map(async (name) => {
      const target = await realpath(join(drive, name)).catch(() => null);
      return target === join(home, name) ? [AbsolutePath.make(target)] : [];
    }),
  );
  return linked.flat();
};

export const readTable = async (home: string): Promise<MountTable> => {
  const mounts = await (process.platform === "darwin" ? darwinMounts() : linuxMounts()).catch(
    (): ReadonlyArray<MountEntry> => [],
  );
  const firmlinks = await readFile("/usr/share/firmlinks", "utf8").then(firmlinksOf, () => []);
  const icloud = AbsolutePath.make(join(home, "Library/Mobile Documents"));
  return {
    mounts,
    firmlinks,
    aliases: await rootAliases(),
    fileProviders: [
      { path: icloud, label: "iCloud Drive" },
      ...(await icloudLinked(home)).map((path) => ({ path, label: "iCloud Drive" })),
    ],
    fileProviderParents: [AbsolutePath.make(join(home, "Library/CloudStorage"))],
  };
};

export const nodePort = (home: string): FolderPort => ({
  table: () => readTable(home),
  list: (dir) =>
    readdir(dir, { withFileTypes: true }).then((entries) =>
      entries.map((entry) => ({ name: entry.name, folder: entry.isDirectory() })),
    ),
  stat: statOf,
  realPath: (path) => realpath(path),
  readText: (path) => readFile(path, "utf8"),
});
