// The Trash of a confined program (Place.ts): moved into by rename, so nothing reaches the user's own
// Trash. A name taken already gets a number, as Finder does.
import { mkdir, rename, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { Effect } from "effect";
import { AbsolutePath } from "../domain/primitives.ts";
import type { TrashedPath } from "../domain/outcome.ts";
import { CommandFailed } from "../errors.ts";

export interface FolderTrash {
  readonly home: AbsolutePath;
  readonly folder: AbsolutePath;
}

export const isAtOrBelow = (path: string, root: string) =>
  path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);

const taken = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

// A free name for `name` in the folder: the name, else `name 2`, `name 3`, …
const freeName = async (folder: string, name: string) => {
  let candidate = join(folder, name);
  for (let number = 2; await taken(candidate); number += 1) {
    candidate = join(folder, `${name} ${number}`);
  }
  return candidate;
};

const moveOne = async (trash: FolderTrash, path: AbsolutePath) => {
  if (!isAtOrBelow(path, trash.home) || isAtOrBelow(path, trash.folder)) {
    throw new Error(`${path} is outside the confined home ${trash.home}`);
  }
  await mkdir(trash.folder, { recursive: true });
  const into = await freeName(trash.folder, basename(path));
  await rename(path, into);
  return { path, trashed: AbsolutePath.make(into) };
};

// Moves every path given, one after another, or fails at the first refused; where each went.
export const moveToFolder = (trash: FolderTrash) => (paths: ReadonlyArray<AbsolutePath>) =>
  Effect.tryPromise({
    try: async () => {
      const into: Array<TrashedPath> = [];
      for (const path of paths) into.push(await moveOne(trash, path));
      return into;
    },
    catch: (cause) =>
      new CommandFailed({
        command: `trash into ${trash.folder}`,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  });

// `/usr/bin/trash -v` says `# Moved "<path>" to "<where>"` for each path it moved.
export const intoOf = (said: string): ReadonlyArray<TrashedPath> =>
  said.split("\n").flatMap((line) => {
    const found = /^#? ?Moved "(.+)" to "(.+)"$/.exec(line.trim());
    return found?.[1] === undefined || found[2] === undefined
      ? []
      : [{ path: AbsolutePath.make(found[1]), trashed: AbsolutePath.make(found[2]) }];
  });
