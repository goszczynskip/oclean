// Real blocks, since the program measures what the disk holds.
import { randomBytes } from "node:crypto";
import { mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const MB = 1_000_000;
export const DAY_MS = 86_400_000;

// A file of `bytes` random bytes (random, so no file system compresses it).
export const blob = async (path: string, bytes: number) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, randomBytes(bytes));
};

export const text = async (path: string, content: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
};

// A folder holding `bytes` in a few files.
export const filled = async (dir: string, bytes: number, files = 4) => {
  const each = Math.max(1, Math.floor(bytes / files));
  for (let index = 0; index < files; index += 1) await blob(join(dir, `part-${index}.bin`), each);
};

// Sets the access and change times of everything at or below `path` to
// `days` ago.
export const age = async (path: string, days: number) => {
  const when = new Date(Date.now() - days * DAY_MS);
  const entries = await readdir(path, { withFileTypes: true, recursive: true }).catch(() => []);
  const paths = entries.map((entry) => join(entry.parentPath, entry.name));
  // Deepest first, so a folder's time is set after its contents changed.
  for (const one of paths.toSorted((a, b) => b.length - a.length)) await utimes(one, when, when);
  await utimes(path, when, when);
};
