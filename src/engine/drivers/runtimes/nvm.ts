// nvm lives in $NVM_DIR, ~/.nvm, or $XDG_CONFIG_HOME/nvm (where its installer puts it when
// XDG_CONFIG_HOME is set): each folder is taken by its real path, once. An alias nvm alone can
// resolve (lts/*) keeps every version. nvm is a shell function: a version is uninstalled by loading
// nvm.sh from its own folder.
import { dirname, join } from "node:path";
import { Effect, Option } from "effect";
import { isStrictlyUnder, tilde } from "../../../domain/paths.ts";
import { type AbsolutePath } from "../../../domain/primitives.ts";
import { Host } from "../../host.ts";
import { pathOf } from "../../walker.ts";
import { owner, under } from "../shared/claims.ts";
import { readText, realOf } from "../shared/probes.ts";
import { ID, type Install, pathsNamed, versionFolders } from "./install.ts";
import { aliasKnown, resolveNvmAlias, versionInside } from "./versions.ts";

// nvm's folders that exist, by real path, each once.
const nvmDirs = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const xdg = host.env("XDG_CONFIG_HOME");
    const candidates = [
      host.env("NVM_DIR"),
      join(home, ".nvm"),
      join(xdg === undefined || xdg === "" ? join(home, ".config") : xdg, "nvm"),
    ].flatMap((dir) =>
      dir === undefined || dir === "" ? [] : Option.toArray(pathOf(dir.replace(/\/+$/, ""))),
    );
    const there = yield* Effect.filter(candidates, (dir) => host.exists(dir));
    return [...new Set(yield* Effect.forEach(there, realOf))];
  });

// The nvm folder a version really lives in: <dir>/versions/node/<version>.
const nvmDirOf = (version: AbsolutePath) => dirname(dirname(dirname(version)));

// The versions the PATH runs, by name, below `root`.
const onPath = (root: AbsolutePath) =>
  Effect.gen(function* () {
    const entries = ((yield* Host).env("PATH") ?? "")
      .split(":")
      .flatMap((entry) => (entry.includes("/versions/node/") ? Option.toArray(pathOf(entry)) : []));
    const real = yield* Effect.forEach(entries, realOf);
    return [...entries, ...real].flatMap((entry) => {
      const version = versionInside(entry, root);
      return version === null ? [] : [version];
    });
  });

const nvmInstall = (dir: AbsolutePath, home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const root = under(dir, "versions/node");
    const folders = yield* versionFolders(root);
    if (folders.length === 0) return null;
    const names = folders.map((one) => one.name);
    const alias = yield* readText(under(dir, "alias/default"));
    const fallback = alias === null ? null : resolveNvmAlias(alias, names);
    const running = yield* onPath(root);
    const canAct = yield* host.exists(under(dir, "nvm.sh"));
    const uninstall = (path: AbsolutePath) =>
      canAct
        ? ([
            "/bin/bash",
            "-c",
            '. "$1/nvm.sh" && nvm uninstall "$2"',
            "nvm",
            nvmDirOf(path),
            path.split("/").at(-1) ?? "",
          ] as const)
        : null;
    return {
      manager: "nvm",
      owner: owner(ID, `nvm:${dir}`, `Node versions (${tilde(dir, home)})`),
      root: dir,
      versions: folders.map((one) => ({
        name: one.name,
        path: one.path,
        label: `Node ${one.name}`,
        uninstall: uninstall(one.path),
      })),
      active: aliasKnown(alias, names)
        ? pathsNamed(folders, [...(fallback === null ? [] : [fallback]), ...running])
        : null,
      prune: null,
    } satisfies Install;
  });

// Each nvm once; a version reached twice is claimed once, and in use when
// either nvm uses it.
export const nvmInstalls = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const dirs = yield* nvmDirs(home);
    const found = (yield* Effect.forEach(dirs, (dir) => nvmInstall(dir, home))).filter(
      (one) => one !== null,
    );
    const inUse = new Set(found.flatMap((one) => [...(one.active ?? [])]));
    const lives = (path: AbsolutePath) => found.find((one) => isStrictlyUnder(path, one.root));
    const seen = new Set<AbsolutePath>();
    return found.map((one): Install => {
      const versions = one.versions.filter((version) => {
        const place = lives(version.path);
        return place === undefined ? !seen.has(version.path) : place === one;
      });
      for (const version of versions) seen.add(version.path);
      return {
        manager: one.manager,
        owner: one.owner,
        root: one.root,
        versions,
        active: one.active === null ? null : inUse,
        prune: one.prune,
      };
    });
  });
