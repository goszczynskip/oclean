// In use: rustup's `toolchain list` default/active/override and $RUSTUP_TOOLCHAIN; `pyenv global`
// and $PYENV_VERSION; asdf's global ~/.tool-versions and $ASDF_<TOOL>_VERSION. Which version a
// project uses only mise knows: its own `mise prune` is offered, never one version. A manager that
// does not answer keeps every version.
import { Effect, Option } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import { type Argv, Host } from "../../host.ts";
import { homeOf, owner, under } from "../shared/claims.ts";
import { readText } from "../shared/probes.ts";
import { ID, type Install, type Manager, pathsNamed, versionFolders } from "./install.ts";
import { firstWords, rustupInUse, toolVersions } from "./versions.ts";

const asked = (argv: Argv) =>
  Effect.gen(function* () {
    return yield* (yield* Host).run(argv).pipe(Effect.option);
  });

const fromEnv = (name: string) =>
  Effect.gen(function* () {
    const set = (yield* Host).env(name);
    return set === undefined || set === "" ? [] : set.split(":");
  });

interface Simple {
  readonly manager: Manager;
  readonly label: string;
  readonly root: AbsolutePath;
  readonly versionsAt: AbsolutePath;
  // The versions in use by name; null when the manager did not answer.
  readonly inUse: ReadonlyArray<string> | null;
  readonly uninstall: (name: string) => Argv;
  readonly name: (version: string) => string;
}

const simpleInstall = (given: Simple) =>
  Effect.gen(function* () {
    const folders = yield* versionFolders(given.versionsAt);
    if (folders.length === 0) return [];
    const install: Install = {
      manager: given.manager,
      owner: owner(ID, given.manager, given.label),
      root: given.root,
      versions: folders.map((one) => ({
        name: one.name,
        path: one.path,
        label: given.name(one.name),
        uninstall: given.inUse === null ? null : given.uninstall(one.name),
      })),
      active: given.inUse === null ? null : pathsNamed(folders, given.inUse),
      prune: null,
    };
    return [install];
  });

export const rustupInstall = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const root = yield* homeOf("RUSTUP_HOME", under(home, ".rustup"));
    const said = yield* asked(["rustup", "toolchain", "list"]);
    return yield* simpleInstall({
      manager: "rustup",
      label: "Rust toolchains (rustup)",
      root,
      versionsAt: under(root, "toolchains"),
      inUse: Option.isNone(said)
        ? null
        : [...rustupInUse(said.value), ...(yield* fromEnv("RUSTUP_TOOLCHAIN"))],
      uninstall: (name) => ["rustup", "toolchain", "uninstall", name],
      name: (version) => `Rust ${version}`,
    });
  });

// pyenv versions holding virtualenvs (pyenv-virtualenv's <version>/envs):
// uninstalling one would take the owner's environments with it, so it stays.
const versionsWithEnvs = (versions: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const names = yield* host.list(versions);
    return yield* Effect.filter(names, (name) =>
      Effect.map(host.list(under(versions, name, "envs")), (envs) => envs.length > 0),
    );
  });

export const pyenvInstall = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const root = yield* homeOf("PYENV_ROOT", under(home, ".pyenv"));
    const said = yield* asked(["pyenv", "global"]);
    const withEnvs = yield* versionsWithEnvs(under(root, "versions"));
    return yield* simpleInstall({
      manager: "pyenv",
      label: "Python versions (pyenv)",
      root,
      versionsAt: under(root, "versions"),
      inUse: Option.isNone(said)
        ? null
        : [...firstWords(said.value), ...(yield* fromEnv("PYENV_VERSION")), ...withEnvs],
      uninstall: (name) => ["pyenv", "uninstall", "-f", name],
      name: (version) => `Python ${version}`,
    });
  });

// One tool's versions in installs/<tool>.
const versionsOfTool = (installs: AbsolutePath, tool: string) =>
  Effect.gen(function* () {
    const folders = yield* versionFolders(under(installs, tool));
    return folders.map((one) => ({
      tool,
      version: one.name,
      name: `${tool} ${one.name}`,
      path: one.path,
    }));
  });

// installs/<tool>/<version>, as one list of "<tool> <version>" names.
const toolInstalls = (installs: AbsolutePath) =>
  Effect.gen(function* () {
    const tools = yield* (yield* Host).list(installs);
    const found = yield* Effect.forEach(tools, (tool) => versionsOfTool(installs, tool));
    return found.flat();
  });

// The global .tool-versions; empty when there is none, null when unreadable.
const globalToolVersions = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const file = under(home, ".tool-versions");
    if (!(yield* (yield* Host).exists(file))) return new Map<string, ReadonlyArray<string>>();
    const text = yield* readText(file);
    return text === null ? null : toolVersions(text);
  });

export const asdfInstall = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const root = yield* homeOf("ASDF_DATA_DIR", under(home, ".asdf"));
    const found = yield* toolInstalls(under(root, "installs"));
    if (found.length === 0) return [];
    const globals = yield* globalToolVersions(home);
    const canAct = (yield* host.onPath("asdf")) && globals !== null;
    const fromVariables = found.flatMap(({ tool }) => {
      const set = host.env(`ASDF_${tool.toUpperCase().replaceAll("-", "_")}_VERSION`);
      return set === undefined ? [] : [`${tool} ${set}`];
    });
    const install: Install = {
      manager: "asdf",
      owner: owner(ID, "asdf", "Runtimes (asdf)"),
      root,
      versions: found.map((one) => ({
        name: one.name,
        path: one.path,
        label: `${one.tool} ${one.version} (asdf)`,
        uninstall: canAct ? ["asdf", "uninstall", one.tool, one.version] : null,
      })),
      active:
        globals === null
          ? null
          : pathsNamed(found, [
              ...[...globals].flatMap(([tool, versions]) => versions.map((v) => `${tool} ${v}`)),
              ...fromVariables,
            ]),
      prune: null,
    };
    return [install];
  });

export const miseInstall = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const data = yield* homeOf("XDG_DATA_HOME", under(home, ".local/share"));
    const root = yield* homeOf("MISE_DATA_DIR", under(data, "mise"));
    const found = yield* toolInstalls(under(root, "installs"));
    if (found.length === 0) return [];
    const install: Install = {
      manager: "mise",
      owner: owner(ID, "mise", "Runtimes (mise)"),
      root,
      versions: found.map((one) => ({
        name: one.name,
        path: one.path,
        label: `${one.tool} ${one.version} (mise)`,
        uninstall: null,
      })),
      active: null,
      prune: (yield* host.onPath("mise")) ? ["mise", "prune", "--yes"] : null,
    };
    return [install];
  });
