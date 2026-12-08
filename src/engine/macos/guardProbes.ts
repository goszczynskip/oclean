// Each answer is null when it could not tell, so the guard stops the action.
// - processes: `ps -axo pid=,ppid=,comm=` and `ps -axo pid=,args=`, joined by pid; read at most once
//   per FRESH_MS. A bundle's processes are matched by its path: NSRunningApplication is out of reach;
//   what ends each (an app's Quit or not, the host) is read from who started it (processLaunch.ts).
// - openFiles: `lsof -Fpcn +D <folder>`, `lsof -Fpcn -- <files>`. lsof exits 1 with +D even when it
//   lists open files (not every file below is open), and with nothing open; it says nothing on
//   stderr then. Exit 1 with an error on stderr and nothing listed, a time-out or any other failure
//   is "could not tell".
// - installed: the app inventory (complete, or it cannot tell) and
//   `mdfind kMDItemCFBundleIdentifier == '<id>'`, each with a time limit.
// - unsynced: a tool that fails is "could not tell", so an evict waits.
// - bootedSimulators: `xcrun simctl list devices booted -j`; at most once per FRESH_MS.
import { Places, type PlacesApi } from "../../system/Places.ts";
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { Clock, Effect, Layer, Ref, Schema } from "effect";
import { AbsolutePath, EpochSeconds } from "../../domain/primitives.ts";
import { execOutcome, type Outcome } from "../../system/exec.ts";
import { AppInventory } from "../drivers/appFootprint/inventory.ts";
import { batches, heldBack } from "../drivers/cloud/status.ts";
import { GuardProbes, type GuardProbesApi, type OpenFile, type ProcessLine } from "../guardEval.ts";
import { launches } from "./processLaunch.ts";
import { newestChange, newestFolderChange } from "../newest.ts";

export type Runner = (
  argv: readonly [string, ...Array<string>],
  timeoutMs: number,
) => Effect.Effect<Outcome>;

export const liveRunner: Runner = ([command, ...args], timeoutMs) =>
  execOutcome(command, args, { timeoutMs, maxOutputBytes: 64 * 1024 * 1024 });

const FRESH_MS = 5_000;
const LSOF_MS = 30_000;
const MDFIND_MS = 5_000;
const SIMCTL_MS = 10_000;
const QUICK_MS = 5_000;

const ok = (outcome: Outcome) =>
  outcome._tag === "Exited" && outcome.code === 0 ? outcome.stdout : null;

// "<pid> <rest of the line>" lines, by pid.
export const byPid = (said: string): ReadonlyMap<number, string> =>
  new Map(
    said.split("\n").flatMap((line) => {
      const match = /^\s*(\d+) (.*)$/.exec(line);
      return match === null ? [] : [[Number(match[1]), match[2] ?? ""] as const];
    }),
  );

// Who this program is in the process table: its own pid, and the script
// every cleanup CLI runs (as given, and with links resolved).
export interface Own {
  readonly pid: number;
  readonly entries: ReadonlyArray<string>;
}

const entriesOf = (script: string | undefined): ReadonlyArray<string> => {
  if (script === undefined) return [];
  const given = resolve(script);
  try {
    return [...new Set([given, realpathSync(given)])];
  } catch {
    return [given];
  }
};

export const ownProcess = (): Own => ({ pid: process.pid, entries: entriesOf(process.argv[1]) });

// "<ppid> <command>" after the pid: the parent and the command.
const parentAndCommand = (rest: string) => {
  const trimmed = rest.trimStart();
  const space = trimmed.indexOf(" ");
  if (space === -1) return { ppid: Number(trimmed), command: "" };
  return { ppid: Number(trimmed.slice(0, space)), command: trimmed.slice(space + 1) };
};

// This program's processes: its own, every other cleanup CLI (the window's
// preflight, app-icon, measure), and all they started (lsof, du, ps). Their
// arguments name what they look at (`--select` and `--selection` hold the
// apps' bundle ids, app-icon an app's caches); none is an app running.
const programPids = (
  parents: ReadonlyMap<number, number>,
  args: ReadonlyMap<number, string>,
  own: Own,
): ReadonlySet<number> => {
  const roots = [...args]
    .filter(([pid, line]) => pid === own.pid || own.entries.some((entry) => line.includes(entry)))
    .map(([pid]) => pid);
  const children = Map.groupBy([...parents], ([, ppid]) => ppid);
  // A set visits what is added while it is walked: every descendant once.
  const found = new Set([own.pid, ...roots]);
  for (const pid of found) {
    for (const [child] of children.get(pid) ?? []) found.add(child);
  }
  return found;
};

// The process table from ps's two listings (`pid ppid comm` and `pid args`),
// without this program's processes, each with what ends it (processLaunch.ts).
// Null when either listing could not be read.
export const processTable = (
  comm: string | null,
  args: string | null,
  own = ownProcess(),
): ReadonlyArray<ProcessLine> | null => {
  if (comm === null || args === null) return null;
  const listed = new Map([...byPid(comm)].map(([pid, rest]) => [pid, parentAndCommand(rest)]));
  const lines = byPid(args);
  const parents = new Map([...listed].map(([pid, one]) => [pid, one.ppid]));
  const program = programPids(parents, lines, own);
  const launchOf = launches(
    new Map([...listed].map(([pid, one]) => [pid, { ppid: one.ppid, exe: one.command }])),
    own.pid,
  );
  return [...lines]
    .filter(([pid]) => !program.has(pid))
    .map(([pid, line]) => ({
      pid,
      name: basename(listed.get(pid)?.command ?? line.split(" ")[0] ?? ""),
      args: line,
      launch: launchOf(pid),
    }));
};

// The open files lsof -Fpcn lists: a "p<pid>" and "c<command>" line for each
// process, then an "n<path>" line per file it holds.
const listedOpen = (said: string): ReadonlyArray<OpenFile> => {
  const open: Array<OpenFile> = [];
  let pid = "";
  let command = "";
  for (const line of said.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    if (line.startsWith("c")) command = line.slice(1);
    if (line.startsWith("n/")) {
      open.push({ path: AbsolutePath.make(line.slice(1)), by: { command, pid: Number(pid) } });
    }
  }
  return open;
};

// What lsof said: the files it lists are open, whatever its exit code; exit
// 0 or 1 with no complaint on stderr and nothing listed means nothing is
// open; anything else could not tell.
export const openFrom = (outcome: Outcome): ReadonlyArray<OpenFile> | null => {
  if (outcome._tag !== "Exited") return null;
  const open = listedOpen(outcome.stdout);
  if (open.length > 0) return open;
  if (outcome.code === 0) return [];
  const complained = (outcome.stderr ?? "").trim() !== "";
  return outcome.code === 1 && !complained ? [] : null;
};

const SimctlBooted = Schema.fromJsonString(
  Schema.Struct({
    devices: Schema.Record(Schema.String, Schema.Array(Schema.Struct({ state: Schema.String }))),
  }),
);

export const bootedFrom = (said: string | null) => {
  if (said === null) return null;
  const decoded = Schema.decodeUnknownOption(SimctlBooted)(said);
  if (decoded._tag === "None") return null;
  return Object.values(decoded.value.devices)
    .flat()
    .filter((device) => device.state === "Booted").length;
};

// The processes a confined program (system/Place.ts) may be held up by: those run from inside its
// home (its apps, helpers started from their bundles), and the host it runs in. Another process
// on the Mac that only names the same bundle id or process name is not its home's: a confined
// program never asks about it, as it closes only its home's apps. Unconfined, every process.
export const withinHome = (
  table: ReadonlyArray<ProcessLine> | null,
  home: string | null,
): ReadonlyArray<ProcessLine> | null =>
  table === null || home === null
    ? table
    : table.filter((line) => line.launch._tag === "Host" || line.args.includes(`${home}/`));

const readTable = (run: Runner, confinedTo: string | null) =>
  Effect.all(
    [
      run(["/bin/ps", "-axo", "pid=,ppid=,comm="], QUICK_MS),
      run(["/bin/ps", "-axo", "pid=,args="], QUICK_MS),
    ],
    { concurrency: 2 },
  ).pipe(Effect.map(([comm, args]) => withinHome(processTable(ok(comm), ok(args)), confinedTo)));

interface Kept<A> {
  readonly at: number;
  readonly value: A;
}

// An answer read again once it is older than FRESH_MS: the steps of a run,
// side by side too, share it.
const freshFrom = <A>(read: Effect.Effect<A>, kept: Ref.Ref<Kept<A> | null>) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const earlier = yield* Ref.get(kept);
    if (earlier !== null && now - earlier.at < FRESH_MS) return earlier.value;
    const value = yield* read;
    yield* Ref.set(kept, { at: now, value });
    return value;
  });

const fresh = <A>(read: Effect.Effect<A>) =>
  Ref.make<Kept<A> | null>(null).pipe(Effect.map((kept) => freshFrom(read, kept)));

// Every answer, or null when any could not tell.
const allOrNothing = <A>(
  found: ReadonlyArray<ReadonlyArray<A> | null>,
): ReadonlyArray<A> | null => {
  const answered = found.filter((one): one is ReadonlyArray<A> => one !== null);
  return answered.length < found.length ? null : answered.flat();
};

const spotlight = (run: Runner, bundleIds: ReadonlyArray<string>) =>
  Effect.forEach(bundleIds, (id) =>
    run(
      ["/usr/bin/mdfind", `kMDItemCFBundleIdentifier == '${id.replaceAll("'", "")}'`],
      MDFIND_MS,
    ).pipe(
      Effect.map((outcome) => {
        const said = ok(outcome);
        return said === null ? null : said.trim() === "" ? [] : [id];
      }),
    ),
  ).pipe(Effect.map(allOrNothing));

const installedProbe = (run: Runner, inventory: typeof AppInventory.Service) =>
  ((ids) =>
    Effect.gen(function* () {
      const { bundles, complete } = yield* inventory.inventory;
      if (!complete) return null;
      const wanted = new Set(
        [...ids.bundleIds, ...ids.teamIds, ...ids.groups].map((id) => id.toLowerCase()),
      );
      const listed = bundles.flatMap((bundle) =>
        [bundle.bundleId, bundle.teamId ?? "", ...bundle.appGroups].filter((id) =>
          wanted.has(id.toLowerCase()),
        ),
      );
      const found = yield* spotlight(run, ids.bundleIds);
      return found === null ? null : [...new Set([...listed, ...found])];
    })) satisfies GuardProbesApi["installed"];

const isFolder = (path: AbsolutePath) =>
  Effect.promise(() =>
    lstat(path).then(
      (stats) => stats.isDirectory(),
      () => false,
    ),
  );

// Open files at or below the paths: folders one by one, files in batches.
// A path that is not there has nothing open (lsof would only complain).
const openFilesProbe = (run: Runner) => (given: ReadonlyArray<AbsolutePath>) =>
  Effect.gen(function* () {
    const there = yield* Effect.forEach(given, (path) => isThere(path));
    const paths = given.filter((_, index) => there[index] === true);
    const kinds = yield* Effect.forEach(paths, isFolder);
    const folders = paths.filter((_, index) => kinds[index] === true);
    const files = paths.filter((_, index) => kinds[index] !== true);
    const inFolders = yield* Effect.forEach(folders, (path) =>
      run(["/usr/sbin/lsof", "-Fpcn", "+D", path], LSOF_MS).pipe(Effect.map(openFrom)),
    );
    const inFiles = yield* Effect.forEach(batches(files), (batch) =>
      run(["/usr/sbin/lsof", "-Fpcn", "--", ...batch], LSOF_MS).pipe(Effect.map(openFrom)),
    );
    return allOrNothing([...inFolders, ...inFiles]);
  });

const identity = (path: AbsolutePath) =>
  Effect.promise(() =>
    lstat(path).then(
      (stats) => ({ device: stats.dev, inode: stats.ino }),
      () => null,
    ),
  );

const realPathOf = (path: AbsolutePath) =>
  Effect.promise(() =>
    realpath(path).then(
      (real) => AbsolutePath.make(real),
      // A path that is gone resolves to nothing to protect.
      (cause: unknown) => (errorCode(cause) === "ENOENT" ? path : null),
    ),
  );

const errorCode = (cause: unknown) =>
  typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : "unknown";

// A tree up to this is walked file by file; a bigger one by its folders.
const EXACT = { entries: 50_000, depth: 64, timeMs: 10_000 };
const FOLDERS = { entries: 5_000_000, depth: 64, timeMs: 30_000 };

const newestProbe =
  (places: PlacesApi) =>
  (path: AbsolutePath): Effect.Effect<EpochSeconds | null> =>
    Effect.gen(function* () {
      if (!(yield* isThere(path))) return EpochSeconds.make(0);
      const exact = yield* newestChange(places, path, EXACT);
      return exact ?? (yield* newestFolderChange(places, path, FOLDERS));
    });

const isThere = (path: AbsolutePath) =>
  Effect.promise(() =>
    lstat(path).then(
      () => true,
      (cause: unknown) => errorCode(cause) !== "ENOENT",
    ),
  );

// CFBundleIdentifier of the app's Info.plist, read once per app.
const bundleIdProbe = (run: Runner) => {
  const known = new Map<string, string | null>();
  return (bundle: AbsolutePath) => {
    const plist = `${bundle}/Contents/Info.plist`;
    return known.has(bundle)
      ? Effect.succeed(known.get(bundle) ?? null)
      : run(
          ["/usr/bin/plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", plist],
          QUICK_MS,
        ).pipe(
          Effect.map((outcome) => {
            const id = ok(outcome)?.trim() ?? "";
            return id === "" ? null : id;
          }),
          Effect.tap((id) => Effect.sync(() => known.set(bundle, id))),
        );
  };
};

// `confinedTo`: the home of a confined program (system/Place.ts), whose process table is its
// home's (withinHome); null for the whole Mac.
export const macGuardProbes = (run: Runner, confinedTo: string | null = null) =>
  Layer.effect(
    GuardProbes,
    Effect.gen(function* () {
      const inventory = yield* AppInventory;
      const places = yield* Places;
      const processes = yield* fresh(Effect.suspend(() => readTable(run, confinedTo)));
      const booted = yield* fresh(
        Effect.suspend(() =>
          run(["/usr/bin/xcrun", "simctl", "list", "devices", "booted", "-j"], SIMCTL_MS),
        ).pipe(Effect.map((outcome) => bootedFrom(ok(outcome)))),
      );
      return {
        processes,
        identity,
        newestChange: newestProbe(places),
        bundleIdAt: bundleIdProbe(run),
        realPath: realPathOf,
        openFiles: openFilesProbe(run),
        installed: installedProbe(run, inventory),
        onPath: (tool) =>
          run(["/usr/bin/which", tool], QUICK_MS).pipe(
            Effect.map((outcome) => (outcome._tag === "Exited" ? outcome.code === 0 : null)),
          ),
        unsynced: (paths) => heldBack((argv) => run(argv, QUICK_MS).pipe(Effect.map(ok)), paths),
        bootedSimulators: booted,
        medium: places.mediumNow,
      } satisfies GuardProbesApi;
    }),
  );
