// Laws: tests/oracles/guards.oracle.test.ts (G1)
import { basename, dirname } from "node:path";
import { Context, Effect, Match } from "effect";
import {
  appBlocker,
  type Blocker,
  processBlocker as blockingProcess,
  simulatorBlocker,
} from "../domain/blocker.ts";
import type { MediumAt } from "../domain/medium.ts";
import { sameMedium } from "./mediumGuard.ts";
import type { AbsolutePath, BundleId, EpochSeconds } from "../domain/primitives.ts";
import { decide, fail, type Guard, pass, type Probe, unknown } from "./guard.ts";
import type { OwnershipMap } from "./ownership.ts";
import { ownerOf } from "./ownership.ts";
import { protectionReason, type Sheltered } from "./protection.ts";
import type { RunningPart } from "../domain/running.ts";

// What ends a running process, as the process table tells it (macos/processLaunch.ts).
export type Launch =
  // It belongs to what runs this program: the app the panel is in (its helpers, its service), or
  // the terminal. Never asked to quit: the cleanup would end with it.
  | { readonly _tag: "Host"; readonly name: string }
  // Quitting this app ends it: the process is inside the bundle of the app launchd started.
  | { readonly _tag: "App"; readonly bundle: AbsolutePath }
  // No app's Quit ends it: a system extension, a privileged helper, or a service launchd keeps
  // (a launch daemon or agent, an XPC service); `app` names the app it came with, if any.
  | {
      readonly _tag: "Background";
      readonly kind: "SystemExtension" | "PrivilegedHelper" | "Service";
      readonly app: string | null;
    }
  // Something else started it (a terminal, a script): the owner ends it there.
  | { readonly _tag: "Started"; readonly by: string }
  // macOS's own (akd, geod, mediaanalysisd): nothing the owner can end, and macOS starts it again.
  // Never asked: its steps are skipped, saying so.
  | { readonly _tag: "System"; readonly name: string };

export interface ProcessLine {
  readonly pid: number;
  readonly name: string;
  // The full command line.
  readonly args: string;
  readonly launch: Launch;
}

interface Identity {
  readonly device: number;
  readonly inode: number;
}

// A file open at or below a path, and the process that holds it.
export interface OpenFile {
  readonly path: AbsolutePath;
  readonly by: { readonly command: string; readonly pid: number } | null;
}

// Each answer is null when the machine could not tell.
export interface GuardProbesApi {
  readonly processes: Effect.Effect<ReadonlyArray<ProcessLine> | null>;
  readonly identity: (path: AbsolutePath) => Effect.Effect<Identity | null>;
  // The newest change at or below the path, within a time budget; a path
  // that is not there has nothing that changed (0).
  readonly newestChange: (path: AbsolutePath) => Effect.Effect<EpochSeconds | null>;
  readonly realPath: (path: AbsolutePath) => Effect.Effect<AbsolutePath | null>;
  // Open files at or below the paths.
  readonly openFiles: (
    paths: ReadonlyArray<AbsolutePath>,
  ) => Effect.Effect<ReadonlyArray<OpenFile> | null>;
  // The bundle id of the app at `bundle` (a .app folder); null when it has
  // none or it cannot be read. Names the app a blocker quits.
  readonly bundleIdAt: (bundle: AbsolutePath) => Effect.Effect<string | null>;
  // Installed per the app inventory and Spotlight; null when the inventory
  // was incomplete or Spotlight did not answer.
  readonly installed: (ids: {
    readonly bundleIds: ReadonlyArray<string>;
    readonly teamIds: ReadonlyArray<string>;
    readonly groups: ReadonlyArray<string>;
  }) => Effect.Effect<ReadonlyArray<string> | null>;
  readonly onPath: (tool: string) => Effect.Effect<boolean | null>;
  // Paths iCloud has not fully uploaded, pinned or in conflict.
  readonly unsynced: (
    paths: ReadonlyArray<AbsolutePath>,
  ) => Effect.Effect<ReadonlyArray<AbsolutePath> | null>;
  readonly bootedSimulators: Effect.Effect<number | null>;
  // The path's medium by the mount table as it is now (system/Places.ts mediumNow).
  readonly medium: (path: AbsolutePath) => Effect.Effect<MediumAt | null>;
}

export class GuardProbes extends Context.Service<GuardProbes, GuardProbesApi>()(
  "mac-cleanup/engine/GuardProbes",
) {}

export interface GuardContext {
  readonly map: OwnershipMap;
  readonly home: AbsolutePath;
  // What runs this cleanup (domain/running.ts): never removed (protection.ts).
  readonly running: ReadonlyArray<RunningPart>;
  // Whether a person is there to type a password (never for scheduled runs).
  readonly attended: boolean;
}

// ---- pure judges -------------------------------------------------------------

const lower = (text: string) => text.toLowerCase();

// Every process of the guard's apps or tools that runs; a background helper only when the app's
// profile does not let it run (guard.helpers).
export const processHits = (
  guard: Extract<Guard, { _tag: "ProcessNotRunning" }>,
  table: ReadonlyArray<ProcessLine>,
): ReadonlyArray<ProcessLine> =>
  table.filter(
    (line) =>
      (guard.helpers !== "MayRun" || line.launch._tag !== "Background") &&
      (guard.names.includes(line.name) ||
        guard.bundlePaths.some((path) => line.args.includes(`${path}/Contents/`)) ||
        guard.bundleIds.some((id: BundleId) => lower(line.args).includes(lower(id)))),
  );

// The first of them; null for none.
const processHit = (
  guard: Extract<Guard, { _tag: "ProcessNotRunning" }>,
  table: ReadonlyArray<ProcessLine>,
): ProcessLine | null => processHits(guard, table)[0] ?? null;

export const processProbe = (
  guard: Extract<Guard, { _tag: "ProcessNotRunning" }>,
  table: ReadonlyArray<ProcessLine> | null,
  blocker?: Blocker,
): Probe => {
  if (table === null) return unknown("the process table could not be read");
  const hit = processHit(guard, table);
  return hit === null ? pass : fail(`${hit.name} is running (pid ${hit.pid})`, blocker);
};

const HELP: Record<Extract<Launch, { _tag: "Background" }>["kind"], string> = {
  SystemExtension:
    "a system extension: quitting its app does not end it, it stays loaded while the app is connected or enabled. Disconnect or turn it off in the app, or in System Settings › General › Login Items & Extensions",
  PrivilegedHelper:
    "a privileged helper that runs as an administrator: quitting its app does not end it. Stop it from the app's own settings or menu",
  Service:
    "a background service macOS keeps running: quitting its app does not end it. Turn it off from the app's own menu or settings (disconnect, stop its engine)",
};

const helpOf = (name: string, launch: Extract<Launch, { _tag: "Background" }>) =>
  `${name}${launch.app === null ? "" : ` (from ${launch.app})`} is ${HELP[launch.kind]}, then Try again — or Skip these.`;

// What the owner can do about a running process: quit the app whose Quit ends it, or deal with
// it where it runs (said in the blocker's help). Null for the host and for macOS's own processes:
// never asked of the owner (law G2: no ask names what the owner cannot end).
export const processBlocker = (
  probes: GuardProbesApi,
  line: ProcessLine,
): Effect.Effect<Blocker | null> =>
  Match.valueTags(line.launch, {
    Host: () => Effect.succeed(null),
    System: () => Effect.succeed(null),
    App: ({ bundle }) =>
      probes
        .bundleIdAt(bundle)
        .pipe(
          Effect.map((bundleId) =>
            bundleId === null
              ? blockingProcess(line.name)
              : appBlocker(bundleId, basename(bundle, ".app"), bundle),
          ),
        ),
    Background: (launch) =>
      Effect.succeed({
        ...blockingProcess(line.name),
        help: helpOf(line.name, launch),
      } satisfies Blocker),
    Started: ({ by }) =>
      Effect.succeed({
        ...blockingProcess(line.name),
        help: `${by} started it, so quitting an app does not end it: end it there, then Try again — or Skip these.`,
      } satisfies Blocker),
  });

// Why a step cannot run while the host runs it: never an ask (quitting the host ends the
// cleanup), the step is left out with this reason.
export const hostReason = (name: string) =>
  `needs ${name} closed, and ${name} runs this cleanup: run \`cleanup apply\` from a terminal with ${name} quit`;

// The first hit that is the host, if any.
export const hostHit = (hits: ReadonlyArray<ProcessLine>) => {
  const hit = hits.find((one) => one.launch._tag === "Host");
  return hit?.launch._tag === "Host" ? hit.launch.name : null;
};

export const idleProbe = (since: EpochSeconds, newest: EpochSeconds | null, path: string) => {
  if (newest === null) return unknown(`when ${path} last changed`);
  return newest > since ? fail(`${path} changed since it was planned`) : pass;
};

const listProbe = (found: ReadonlyArray<string> | null, what: string, query: string) => {
  if (found === null) return unknown(query);
  return found.length === 0 ? pass : fail(`${what}: ${found.join(", ")}`);
};

const protectedProbe = (paths: ReadonlyArray<AbsolutePath>, sheltered: Sheltered) => {
  const why = paths
    .map((path) => protectionReason(path, sheltered))
    .find((reason) => reason !== null);
  return why === undefined || why === null ? pass : fail(why);
};

const cloudProbe = (paths: ReadonlyArray<AbsolutePath>, map: OwnershipMap): Probe => {
  const sealed = paths
    .map((path) => ownerOf(map, path))
    .find((claim) => claim?.boundary === "Sealed");
  return sealed === undefined || sealed === null ? pass : fail(`${sealed.path} is a cloud folder`);
};

const bootedProbe = (booted: number | null): Probe => {
  if (booted === null) return unknown("which simulators are booted");
  return booted === 0 ? pass : fail(`${booted} simulator(s) booted`, simulatorBlocker(booted));
};

// Who holds an open file, as the process table tells it: what the owner can do about it (null:
// nothing to ask), and whether it is macOS's own.
export interface Holder {
  readonly pid: number;
  readonly name: string;
  readonly blocker: Blocker | null;
  readonly macOs: boolean;
}

// Open files, with who holds each. Asked only when the owner can end every holder (the first is
// asked); held by macOS's own processes, or by one nothing here can end, the step is skipped,
// saying who holds it (law G2: no ask names what the owner cannot end).
export const openProbe = (
  open: ReadonlyArray<OpenFile> | null,
  holders: ReadonlyArray<Holder>,
): Probe => {
  if (open === null) return unknown("lsof");
  if (open.length === 0) return pass;
  const said = open.map((one) =>
    one.by === null ? one.path : `${one.path} (${one.by.command} pid ${one.by.pid})`,
  );
  const reason = `open: ${said.join(", ")}`;
  const macOs = [...new Set(holders.filter((one) => one.macOs).map((one) => one.name))];
  if (macOs.length > 0) return fail(`${reason} — macOS keeps it open (${macOs.join(", ")})`);
  const blockers = holders.flatMap((one) => (one.blocker === null ? [] : [one.blocker]));
  const everyone = open.every((one) => one.by !== null) && blockers.length === holders.length;
  const [first] = blockers;
  return everyone && first !== undefined ? fail(reason, first) : fail(reason);
};

// One process holding some of the files, with what the owner can do about it.
const holderOf = (
  probes: GuardProbesApi,
  table: ReadonlyArray<ProcessLine> | null,
  open: ReadonlyArray<OpenFile>,
  pid: number,
): Effect.Effect<Holder> =>
  Effect.gen(function* () {
    const name = open.find((one) => one.by?.pid === pid)?.by?.command ?? String(pid);
    const line = table?.find((one) => one.pid === pid);
    if (line === undefined) return { pid, name, blocker: null, macOs: false };
    const blocker = yield* processBlocker(probes, line);
    return { pid, name, blocker, macOs: line.launch._tag === "System" };
  });

// Each process holding one of the files, once.
const holdersOf = (probes: GuardProbesApi, open: ReadonlyArray<OpenFile>) =>
  Effect.gen(function* () {
    const pids = [...new Set(open.flatMap((one) => (one.by === null ? [] : [one.by.pid])))];
    if (pids.length === 0) return [];
    const table = yield* probes.processes;
    return yield* Effect.forEach(pids, (pid) => holderOf(probes, table, open, pid));
  });

const notOpen = (probes: GuardProbesApi, paths: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const open = yield* probes.openFiles(paths);
    return openProbe(open, open === null ? [] : yield* holdersOf(probes, open));
  });

// ---- evaluation --------------------------------------------------------------

// Nothing at or below the paths changed since; with `each`, a path that changed (or could not be
// told) is left out and the others go, unless none is left.
const notModified = (
  probes: GuardProbesApi,
  { paths, since, each: single }: Extract<Guard, { _tag: "NotModifiedSince" }>,
) =>
  Effect.gen(function* () {
    const found = yield* Effect.forEach(paths, (path) =>
      probes.newestChange(path).pipe(Effect.map((newest) => idleProbe(since, newest, path))),
    );
    const failed = found.flatMap((probe, at) =>
      probe._tag === "Pass" ? [] : [{ path: paths[at] ?? paths[0], probe }],
    );
    const [first] = failed;
    if (first === undefined) return pass;
    if (single !== true || failed.length === paths.length) return first.probe;
    const leftOut = failed.map(({ path, probe }) => ({
      path,
      reason: probe._tag === "Fail" ? probe.reason : `could not tell: ${probe.reason}`,
    }));
    return { _tag: "Pass", leftOut } satisfies Probe;
  });

const each = <A>(
  paths: ReadonlyArray<AbsolutePath>,
  probe: (path: AbsolutePath) => Effect.Effect<Probe, never, A>,
) =>
  Effect.forEach(paths, probe).pipe(
    Effect.map((probes) => probes.find((one) => one._tag !== "Pass") ?? pass),
  );

const notMountPoint = (probes: GuardProbesApi, path: AbsolutePath) =>
  Effect.all([probes.identity(path), probes.identity(dirname(path) as AbsolutePath)]).pipe(
    Effect.map(([own, parent]) => {
      if (own === null || parent === null) return unknown(`the device of ${path}`);
      return own.device === parent.device ? pass : fail(`${path} is a mount point`);
    }),
  );

// Symlinks are resolved first: a link into a protected place is protected.
const notProtected = (probes: GuardProbesApi, path: AbsolutePath, sheltered: Sheltered) =>
  probes
    .realPath(path)
    .pipe(
      Effect.map((real) =>
        real === null ? unknown(`where ${path} leads`) : protectedProbe([path, real], sheltered),
      ),
    );

// A running app or tool fails the guard, naming what the owner can do; the host fails it with
// no blocker (nothing to ask: the step is left out, saying why).
const notRunning = (probes: GuardProbesApi, guard: Extract<Guard, { _tag: "ProcessNotRunning" }>) =>
  Effect.gen(function* () {
    const table = yield* probes.processes;
    const host = table === null ? null : hostHit(processHits(guard, table));
    if (host !== null) return fail(hostReason(host));
    const hit = table === null ? null : processHit(guard, table);
    const blocker = hit === null ? null : yield* processBlocker(probes, hit);
    return processProbe(guard, table, blocker ?? undefined);
  });

export const evaluate = (guard: Guard, context: GuardContext) =>
  Effect.gen(function* () {
    const probes = yield* GuardProbes;
    return yield* Match.valueTags(guard, {
      ProcessNotRunning: (one) => notRunning(probes, one),
      NotModifiedSince: (idle) => notModified(probes, idle),
      SameIdentity: ({ path, device, inode }) =>
        probes.identity(path).pipe(
          Effect.map((now) => {
            if (now === null) return unknown(`the identity of ${path}`);
            const same = now.device === device && now.inode === inode;
            return same ? pass : fail(`${path} was replaced since it was planned`);
          }),
        ),
      NotMountPoint: ({ paths }) => each(paths, (path) => notMountPoint(probes, path)),
      NotProtected: ({ paths }) => each(paths, (path) => notProtected(probes, path, context)),
      NoOpenHandles: ({ paths }) => notOpen(probes, paths),
      OwnerAbsent: (ids) =>
        probes.installed(ids).pipe(Effect.map((found) => listProbe(found, "installed", "apps"))),
      ToolAvailable: ({ tool }) =>
        probes.onPath(tool).pipe(
          Effect.map((there) => {
            if (there === null) return unknown(`whether ${tool} is installed`);
            return there ? pass : fail(`${tool} is not installed`);
          }),
        ),
      NotCloudFolder: ({ paths }) => Effect.succeed(cloudProbe(paths, context.map)),
      CloudSynced: ({ paths }) =>
        probes.unsynced(paths).pipe(Effect.map((left) => listProbe(left, "not synced", "iCloud"))),
      NoBootedSimulator: () => probes.bootedSimulators.pipe(Effect.map(bootedProbe)),
      // Attended, the effect asks for the password itself (Finder does).
      AdminRequired: ({ reason }) =>
        Effect.succeed(context.attended ? pass : fail(`needs an administrator: ${reason}`)),
      SameMedium: ({ places }) => sameMedium(probes, places),
    });
  });

// Every guard of a proposal, judged together.
export const evaluateAll = (guards: ReadonlyArray<Guard>, context: GuardContext) =>
  Effect.forEach(guards, (guard) => evaluate(guard, context)).pipe(Effect.map(decide));
