// Read-only detection. An app engine with no folder here (a leftover context) is not an instance;
// a remote context (tcp://, ssh://) is not this disk's.
import { Effect, Option, Schema } from "effect";
import { isStrictlyUnder } from "../../../domain/paths.ts";
import type { AbsolutePath, EpochSeconds } from "../../../domain/primitives.ts";
import type { OwnerRef } from "../../claim.ts";
import { type Argv, Host } from "../../host.ts";
import { DriverId } from "../../ids.ts";
import { owner, under } from "../shared/claims.ts";
import { ContextRow, rowsOf } from "./listings.ts";
import { daemonProblem, DockerInfo } from "./output.ts";

export const ID = DriverId.make("docker");

export type EngineKind =
  | "dockerDesktop"
  | "orbstack"
  | "rancherDesktop"
  | "colima"
  | "lima"
  | "podman"
  | "daemon";

type InstanceState = "Running" | "Stopped" | "Unknown";

export interface Instance {
  readonly kind: EngineKind;
  readonly name: string;
  readonly owner: OwnerRef;
  // Its data on this disk: VM disk images, configuration, logs.
  readonly paths: ReadonlyArray<AbsolutePath>;
  readonly state: InstanceState;
  // The docker context that reaches it; null when docker cannot.
  readonly context: string | null;
  // The podman connection that reaches it.
  readonly connection: string | null;
  // The engine's own command deleting this instance and its disk; null when
  // the engine has none (Docker Desktop, OrbStack, Rancher Desktop).
  readonly remove: Argv | null;
  readonly lastStart: EpochSeconds | null;
}

// An engine's folders its instances share (~/.colima, ~/.lima, Podman's).
export interface EngineRoot {
  readonly owner: OwnerRef;
  readonly path: AbsolutePath;
}

export const LABELS: Readonly<Record<EngineKind, string>> = {
  dockerDesktop: "Docker Desktop",
  orbstack: "OrbStack",
  rancherDesktop: "Rancher Desktop",
  colima: "Colima",
  lima: "Lima",
  podman: "Podman machine",
  daemon: "Docker",
};

const SINGLE: ReadonlySet<EngineKind> = new Set([
  "dockerDesktop",
  "orbstack",
  "rancherDesktop",
  "daemon",
]);

export const instanceOwner = (kind: EngineKind, name: string) =>
  SINGLE.has(kind)
    ? owner(ID, kind, LABELS[kind])
    : owner(ID, `${kind}:${name}`, `${LABELS[kind]} (${name})`);

export const CLI = owner(ID, "cli", "Docker CLI data");

// Which engine a local context reaches, and its instance's name; null for a
// remote context or one we do not know.
export const contextEngine = (
  row: ContextRow,
  home: AbsolutePath,
  platform: string,
): { readonly kind: EngineKind; readonly name: string } | null => {
  if (!row.DockerEndpoint.startsWith("unix://")) return null;
  const socket = row.DockerEndpoint.slice("unix://".length);
  if (row.Name === "desktop-linux" || socket === under(home, ".docker/run/docker.sock")) {
    return { kind: "dockerDesktop", name: row.Name };
  }
  if (row.Name === "orbstack" || isStrictlyUnder(socket, under(home, ".orbstack"))) {
    return { kind: "orbstack", name: row.Name };
  }
  if (row.Name === "rancher-desktop" || isStrictlyUnder(socket, under(home, ".rd"))) {
    return { kind: "rancherDesktop", name: row.Name };
  }
  const colima = under(home, ".colima");
  if (isStrictlyUnder(socket, colima)) {
    return { kind: "colima", name: socket.slice(colima.length + 1).split("/")[0] ?? "default" };
  }
  const lima = under(home, ".lima");
  if (isStrictlyUnder(socket, lima)) {
    return { kind: "lima", name: socket.slice(lima.length + 1).split("/")[0] ?? "default" };
  }
  // On a Mac the default socket is whichever app linked it: not an instance.
  return platform === "linux" && socket === "/var/run/docker.sock"
    ? { kind: "daemon", name: row.Name }
    : null;
};

export const listContexts = Effect.gen(function* () {
  const host = yield* Host;
  if (!(yield* host.onPath("docker"))) return [];
  const said = yield* host.run(["docker", "context", "ls", "--format", "json"]).pipe(Effect.option);
  return Option.isSome(said) ? rowsOf(ContextRow, said.value) : [];
});

// What `docker --context <c> info` says; null when it does not answer.
export const contextInfo = (context: string) =>
  Effect.gen(function* () {
    const said = yield* (yield* Host)
      .run(["docker", "--context", context, "info", "--format", "{{json .}}"])
      .pipe(Effect.option);
    if (Option.isNone(said)) return null;
    return Option.getOrNull(yield* Schema.decodeEffect(DockerInfo)(said.value).pipe(Effect.option));
  });

const contextState = (context: string) =>
  Effect.map(contextInfo(context), (info): InstanceState =>
    info !== null && daemonProblem(info) === null ? "Running" : "Stopped",
  );

const ORBSTACK_GROUP = ".dev.orbstack";

const appFolders = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const groups = under(home, "Library/Group Containers");
    const orbGroups = (yield* (yield* Host).list(groups))
      .filter((name) => name.endsWith(ORBSTACK_GROUP))
      .map((name) => under(groups, name));
    const support = under(home, "Library/Application Support/rancher-desktop");
    return {
      dockerDesktop: [
        under(home, "Library/Containers/com.docker.docker"),
        under(groups, "group.com.docker"),
      ],
      orbstack: [...orbGroups, under(home, ".orbstack")],
      rancherDesktop: [support, under(home, "Library/Caches/rancher-desktop"), under(home, ".rd")],
    } as const;
  });

type AppKind = "dockerDesktop" | "orbstack" | "rancherDesktop";

const contextFor = (
  kind: EngineKind,
  contexts: ReadonlyArray<ContextRow>,
  home: AbsolutePath,
  platform: string,
) => contexts.find((row) => contextEngine(row, home, platform)?.kind === kind)?.Name ?? null;

const appInstance = (
  kind: AppKind,
  folders: ReadonlyArray<AbsolutePath>,
  contexts: ReadonlyArray<ContextRow>,
) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const paths = yield* Effect.filter(folders, (path) => host.exists(path));
    if (paths.length === 0) return [];
    const context = contextFor(kind, contexts, host.home, host.platform);
    const instance: Instance = {
      kind,
      name: LABELS[kind],
      owner: instanceOwner(kind, LABELS[kind]),
      paths,
      state: context === null ? "Unknown" : yield* contextState(context),
      context,
      connection: null,
      remove: null,
      lastStart: null,
    };
    return [instance];
  });

// Docker Desktop, OrbStack and Rancher Desktop: one instance each, when its
// folders are here; it runs when its context answers.
export const appInstances = (home: AbsolutePath, contexts: ReadonlyArray<ContextRow>) =>
  Effect.gen(function* () {
    const folders = yield* appFolders(home);
    const kinds: ReadonlyArray<AppKind> = ["dockerDesktop", "orbstack", "rancherDesktop"];
    const found = yield* Effect.forEach(kinds, (kind) =>
      appInstance(kind, folders[kind], contexts),
    );
    return found.flat();
  });
