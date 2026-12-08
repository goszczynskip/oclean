// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Effect, Schema } from "effect";
import { isAtOrUnder } from "../../../domain/paths.ts";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { OwnerRef } from "../../claim.ts";
import { type Argv, Host } from "../../host.ts";
import { DriverId } from "../../ids.ts";
import { under } from "../shared/claims.ts";
import { realOf } from "../shared/probes.ts";

export const ID = DriverId.make("runtimes");

export const Manager = Schema.Literals(["nvm", "rustup", "pyenv", "asdf", "mise"]);
export type Manager = typeof Manager.Type;

export interface Version {
  // As the manager names it: "v20.11.1", "stable-aarch64-apple-darwin", "nodejs 20.11.1".
  readonly name: string;
  readonly path: AbsolutePath;
  readonly label: string;
  // The manager's command that removes it; null when the manager is not there.
  readonly uninstall: Argv | null;
}

export interface Install {
  readonly manager: Manager;
  readonly owner: OwnerRef;
  // The manager's own folder, claimed whole (downloads, aliases, plugins).
  readonly root: AbsolutePath;
  readonly versions: ReadonlyArray<Version>;
  // The versions in use, by path; null when the manager could not tell, and
  // then no version is offered.
  readonly active: ReadonlySet<AbsolutePath> | null;
  // A command that removes every version no config uses (mise prune).
  readonly prune: Argv | null;
}

// The version folders directly inside `root`, each by its real path. A
// symlink into another version is part of that version, not one of its own:
// mise's "20" or "latest", a pyenv virtualenv (versions/<env> →
// <version>/envs/<env>).
export const versionFolders = (root: AbsolutePath) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(root);
    const found = yield* Effect.forEach(names, (name) =>
      Effect.map(realOf(under(root, name)), (path) => ({ name, path })),
    );
    const real = found.filter((one) => one.path === under(root, one.name));
    const links = found.filter(
      (one) =>
        one.path !== under(root, one.name) &&
        !real.some((other) => isAtOrUnder(one.path, other.path)),
    );
    // Two links to one place outside `root` are one version.
    const once = links.filter(
      (one, at) => links.findIndex((other) => other.path === one.path) === at,
    );
    return [...real, ...once];
  });

// The paths of `versions` whose names are in `names`.
export const pathsNamed = (
  versions: ReadonlyArray<{ readonly name: string; readonly path: AbsolutePath }>,
  names: Iterable<string>,
): ReadonlySet<AbsolutePath> => {
  const wanted = new Set(names);
  return new Set(versions.filter((one) => wanted.has(one.name)).map((one) => one.path));
};
