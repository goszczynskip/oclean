// - Colima: `colima delete --data --force <profile>` (with --data the data disk goes too);
// - Lima: `limactl delete <name>` refuses a running instance;
// - Podman: `podman machine rm -f <name>`.
// Each engine's root folder is claimed for the engine itself, so what its instances share is
// counted once.
import { Effect, Option } from "effect";
import { isStrictlyUnder } from "../../../domain/paths.ts";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import { type Argv, Host } from "../../host.ts";
import { homeOf, owner, under } from "../shared/claims.ts";
import { type EngineRoot, ID, type Instance, instanceOwner } from "./instances.ts";
import {
  ColimaRow,
  type ContextRow,
  isRunning,
  LimaRow,
  machineName,
  PodmanConnection,
  PodmanMachine,
  rowsOf,
  startedAt,
} from "./listings.ts";

const listed = (argv: Argv) =>
  Effect.gen(function* () {
    const host = yield* Host;
    if (!(yield* host.onPath(argv[0]))) return null;
    return Option.getOrNull(yield* host.run(argv).pipe(Effect.option));
  });

const rootOf = (key: string, label: string, path: AbsolutePath) =>
  Effect.gen(function* () {
    const there = yield* (yield* Host).exists(path);
    return there ? [{ owner: owner(ID, key, label), path } satisfies EngineRoot] : [];
  });

const existing = (paths: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const host = yield* Host;
    return yield* Effect.filter(paths, (path) => host.exists(path));
  });

const stateOf = (running: boolean) => (running ? "Running" : "Stopped");

// The context whose socket lies in one of `paths`.
const contextIn = (contexts: ReadonlyArray<ContextRow>, paths: ReadonlyArray<AbsolutePath>) =>
  contexts.find((row) => paths.some((path) => row.DockerEndpoint.startsWith(`unix://${path}/`)))
    ?.Name ?? null;

const colimaInstance = (root: AbsolutePath, row: ColimaRow, contexts: ReadonlyArray<ContextRow>) =>
  Effect.gen(function* () {
    const vm = row.name === "default" ? "colima" : `colima-${row.name}`;
    const paths = yield* existing([
      under(root, row.name),
      under(root, "_lima", vm),
      under(root, "_lima/_disks", vm),
    ]);
    const named = contexts.find((one) => one.Name === vm)?.Name ?? null;
    const instance: Instance = {
      kind: "colima",
      name: row.name,
      owner: instanceOwner("colima", row.name),
      paths,
      state: stateOf(isRunning(row.status)),
      context: contextIn(contexts, paths) ?? named,
      connection: null,
      remove: ["colima", "delete", "--data", "--force", row.name],
      lastStart: null,
    };
    return instance;
  });

export const colima = (home: AbsolutePath, contexts: ReadonlyArray<ContextRow>) =>
  Effect.gen(function* () {
    const root = under(home, ".colima");
    const roots = yield* rootOf("colima", "Colima (shared)", root);
    const said = yield* listed(["colima", "list", "--json"]);
    const rows = said === null ? [] : rowsOf(ColimaRow, said);
    const instances = yield* Effect.forEach(rows, (row) => colimaInstance(root, row, contexts));
    return { roots, instances };
  });

export const lima = (home: AbsolutePath, contexts: ReadonlyArray<ContextRow>) =>
  Effect.gen(function* () {
    const root = yield* homeOf("LIMA_HOME", under(home, ".lima"));
    const roots = yield* rootOf("lima", "Lima (shared)", root);
    const said = yield* listed(["limactl", "list", "--json"]);
    const rows = (said === null ? [] : rowsOf(LimaRow, said)).filter((row) =>
      isStrictlyUnder(row.dir, root),
    );
    const instances = rows.map((row): Instance => ({
      kind: "lima",
      name: row.name,
      owner: instanceOwner("lima", row.name),
      paths: [row.dir],
      state: stateOf(isRunning(row.status)),
      context: contextIn(contexts, [row.dir]),
      connection: null,
      remove: ["limactl", "delete", row.name],
      lastStart: null,
    }));
    return { roots, instances };
  });

const isMachineFile = (file: string, name: string) =>
  file === name || file.startsWith(`${name}-`) || file.startsWith(`${name}.`);

// One provider's files of the machine.
const providerFiles = (folder: AbsolutePath, name: string) =>
  Effect.gen(function* () {
    const names = yield* (yield* Host).list(folder);
    return names.filter((file) => isMachineFile(file, name)).map((file) => under(folder, file));
  });

// A machine's files in each provider's folder: <name>-<arch>.raw and the like.
const machineFiles = (machines: AbsolutePath, name: string) =>
  Effect.gen(function* () {
    const providers = yield* (yield* Host).list(machines);
    const found = yield* Effect.forEach(providers, (provider) =>
      providerFiles(under(machines, provider), name),
    );
    return found.flat();
  });

const podmanInstance = (
  root: AbsolutePath,
  row: PodmanMachine,
  connections: ReadonlyArray<PodmanConnection>,
) =>
  Effect.gen(function* () {
    const name = machineName(row.Name);
    const instance: Instance = {
      kind: "podman",
      name,
      owner: instanceOwner("podman", name),
      paths: yield* machineFiles(under(root, "machine"), name),
      state: stateOf(row.Running),
      context: null,
      connection: connections.find((one) => one.Name === name)?.Name ?? null,
      remove: ["podman", "machine", "rm", "-f", name],
      lastStart: startedAt(row.LastUp),
    };
    return instance;
  });

export const podman = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const root = under(home, ".local/share/containers/podman");
    const roots = yield* rootOf("podman", "Podman (shared)", root);
    const said = yield* listed(["podman", "machine", "list", "--format", "json"]);
    const rows = said === null ? [] : rowsOf(PodmanMachine, said);
    const links = yield* listed(["podman", "system", "connection", "list", "--format", "json"]);
    const connections = links === null ? [] : rowsOf(PodmanConnection, links);
    const instances = yield* Effect.forEach(rows, (row) => podmanInstance(root, row, connections));
    return { roots, instances };
  });
