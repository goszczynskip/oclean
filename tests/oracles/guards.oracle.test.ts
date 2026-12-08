// Only a guard's pass lets a step go (law G1), and no ask names what the owner cannot end (G2): on every kind of guard, as a
// stored step reads it back, and every answer of the machine, a failing guard
// stops the step, one whose probe could not tell stops it too, saying so,
// what the owner can deal with (an app open, a process, a simulator) is named
// as its blocker, and a stop says what is in the way.
import { array, boolean, constantFrom, nat, option, record } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { Effect, Layer, Schema } from "effect";
import type { AbsolutePath, EpochSeconds } from "../../src/domain/primitives.ts";
import type { Guard } from "../../src/engine/guard.ts";
import type { GuardProbesApi, ProcessLine } from "../../src/engine/guardEval.ts";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";

const HOME = "/h" as AbsolutePath;
const PATH = "/h/a" as AbsolutePath;
const SINCE = 100 as EpochSeconds;
const XCODE = "/Applications/Xcode.app" as AbsolutePath;
const XCODE_ID = "com.apple.dt.Xcode";
const SKETCHBOOK_ID = "com.example.sketchbook";
const KINDS = [
  "ProcessNotRunning",
  "NotModifiedSince",
  "SameIdentity",
  "NotMountPoint",
  "NotProtected",
  "NoOpenHandles",
  "OwnerAbsent",
  "ToolAvailable",
  "NotCloudFolder",
  "CloudSynced",
  "NoBootedSimulator",
  "AdminRequired",
] as const;

// What a ProcessNotRunning guard names its app by: its executable's name, its
// bundle id, or its bundle's path.
type Match = "name" | "id" | "path";

// A process that runs: the app itself, a tool of the same name, the app run
// from a relative path, or a helper inside the app that names its bundle id
// in another case.
// What Quit ends is the app's; a background helper (a launch daemon of the app) and a tool a
// terminal started are not; the host (what runs the cleanup) is never a blocker.
// macOS's own (a daemon of the system) is never a blocker either (G2).
type Running = "none" | "app" | "tool" | "relative" | "helper" | "background" | "host" | "system";

// Who holds an open file: nobody lsof names, an app the owner can quit, a daemon of macOS's own,
// a process the table does not list.
type Holder = "none" | "app" | "macos" | "stray";

// One guard and every answer the machine might give it; null: it could not tell.
interface Draft {
  readonly kind: (typeof KINDS)[number];
  readonly match: Match;
  readonly running: Running | null;
  readonly bundleId: boolean;
  readonly changedAfter: number | null;
  readonly device: number | null;
  readonly parentDevice: number | null;
  readonly real: "/h/a" | "/h/.ssh/key" | "/System/x" | null;
  // Each open file, and who holds it.
  readonly open: ReadonlyArray<Holder> | null;
  readonly installed: number | null;
  readonly onPath: boolean | null;
  readonly sealed: boolean;
  readonly unsynced: number | null;
  readonly booted: number | null;
}

interface Plan {
  readonly guards: ReadonlyArray<Draft>;
  readonly attended: boolean;
}

const maybe = <T>(arb: import("fast-check").Arbitrary<T>) => option(arb, { nil: null });

const draftArb = record({
  kind: constantFrom(...KINDS),
  match: constantFrom<Match>("name", "id", "path"),
  running: maybe(
    constantFrom<Running>(
      "none",
      "app",
      "tool",
      "relative",
      "helper",
      "background",
      "host",
      "system",
    ),
  ),
  bundleId: boolean(),
  changedAfter: maybe(nat(200)),
  device: maybe(constantFrom(1, 2)),
  parentDevice: maybe(constantFrom(1, 2)),
  real: maybe(constantFrom("/h/a" as const, "/h/.ssh/key" as const, "/System/x" as const)),
  open: maybe(array(constantFrom<Holder>("none", "app", "macos", "stray"), { maxLength: 2 })),
  installed: maybe(nat(1)),
  onPath: maybe(boolean()),
  sealed: boolean(),
  unsynced: maybe(nat(1)),
  booted: maybe(nat(2)),
});

const historyArb = record({
  guards: array(draftArb, { minLength: 1, maxLength: 4 }),
  attended: boolean(),
});

const OWNER_IDS = {
  bundleIds: ["com.x"],
  teamIds: ["ABCDE12345"],
  groups: ["group.x"],
} as const;

const PROCESS_GUARDS: Record<Match, unknown> = {
  name: { _tag: "ProcessNotRunning", bundleIds: [], names: ["Xcode"], bundlePaths: [] },
  id: { _tag: "ProcessNotRunning", bundleIds: [XCODE_ID], names: [], bundlePaths: [] },
  path: { _tag: "ProcessNotRunning", bundleIds: [], names: [], bundlePaths: [XCODE] },
};

// Each guard as its driver encodes it on a proposal.
const ENCODED: Record<Exclude<Draft["kind"], "ProcessNotRunning">, unknown> = {
  NotModifiedSince: { _tag: "NotModifiedSince", paths: [PATH], since: SINCE },
  SameIdentity: { _tag: "SameIdentity", path: PATH, device: 1, inode: 7 },
  NotMountPoint: { _tag: "NotMountPoint", paths: [PATH] },
  NotProtected: { _tag: "NotProtected", paths: [PATH] },
  NoOpenHandles: { _tag: "NoOpenHandles", paths: [PATH] },
  OwnerAbsent: { _tag: "OwnerAbsent", ...OWNER_IDS },
  ToolAvailable: { _tag: "ToolAvailable", tool: "git" },
  NotCloudFolder: { _tag: "NotCloudFolder", paths: [PATH] },
  CloudSynced: { _tag: "CloudSynced", paths: [PATH] },
  NoBootedSimulator: { _tag: "NoBootedSimulator" },
  AdminRequired: { _tag: "AdminRequired", reason: "root" },
};

const encodedOf = (one: Draft) =>
  one.kind === "ProcessNotRunning" ? PROCESS_GUARDS[one.match] : ENCODED[one.kind];

const IN_XCODE = { _tag: "App", bundle: XCODE } as const;
const BY_TERMINAL = { _tag: "Started", by: "Terminal" } as const;

const LINES: Record<Exclude<Running, "none">, ProcessLine> = {
  app: { pid: 2, name: "Xcode", args: `${XCODE}/Contents/MacOS/Xcode`, launch: IN_XCODE },
  tool: { pid: 1, name: "Xcode", args: "Xcode --build", launch: BY_TERMINAL },
  relative: {
    pid: 4,
    name: "Xcode",
    args: "Xcode.app/Contents/MacOS/Xcode",
    launch: BY_TERMINAL,
  },
  helper: {
    pid: 5,
    name: "XCBBuildService",
    args: `${XCODE}/Contents/SharedFrameworks/XCBBuildService --bundle COM.APPLE.DT.XCODE`,
    launch: IN_XCODE,
  },
  background: {
    pid: 6,
    name: "Xcode",
    args: `${XCODE}/Contents/Library/Daemon/Xcode --daemon`,
    launch: { _tag: "Background", kind: "Service", app: "Xcode" },
  },
  host: {
    pid: 8,
    name: "Xcode",
    args: `${XCODE}/Contents/MacOS/Xcode --runs-the-cleanup`,
    launch: { _tag: "Host", name: "Xcode" },
  },
  system: {
    pid: 9,
    name: "Xcode",
    args: "/System/Library/PrivateFrameworks/Xcode.framework/Support/Xcode com.apple.dt.Xcode",
    launch: { _tag: "System", name: "Xcode" },
  },
};

const SKETCHBOOK = "/Applications/Sketchbook.app" as AbsolutePath;

// The process holding the open file at `at`, as the table lists it.
const holderLine = (holder: Holder, at: number): ProcessLine | null => {
  const pid = 30 + at;
  if (holder === "app") {
    const args = `${SKETCHBOOK}/Contents/MacOS/Sketchbook`;
    return { pid, name: "Sketchbook", args, launch: { _tag: "App", bundle: SKETCHBOOK } };
  }
  if (holder === "macos") {
    const args = "/System/Library/PrivateFrameworks/AuthKit.framework/Support/akd";
    return { pid, name: "akd", args, launch: { _tag: "System", name: "akd" } };
  }
  return null;
};

const many = <T>(count: number | null, one: T): ReadonlyArray<T> | null =>
  count === null ? null : Array.from({ length: count }, () => one);

const deviceOf = (device: number | null, inode: number) =>
  device === null ? null : { device, inode };

const onlyAt = <T>(paths: ReadonlyArray<string>, answer: T): T | null =>
  paths.length === 1 && paths[0] === PATH ? answer : null;

const sameIds = (ids: Parameters<GuardProbesApi["installed"]>[0]) =>
  JSON.stringify([ids.bundleIds, ids.teamIds, ids.groups]) ===
  JSON.stringify([OWNER_IDS.bundleIds, OWNER_IDS.teamIds, OWNER_IDS.groups]);

const COMMANDS: Record<Holder, string> = {
  none: "",
  app: "Sketchbook",
  macos: "akd",
  stray: "sqlite",
};

const openOf = (one: Draft) =>
  one.open?.map((held, at) => ({
    path: `${PATH}/f${at}` as AbsolutePath,
    by: held === "none" ? null : { command: COMMANDS[held], pid: 30 + at },
  })) ?? null;

// The table the machine answers: the guard's process, and who holds its open files.
const tableOf = (one: Draft): ReadonlyArray<ProcessLine> | null => {
  if (one.running === null) return null;
  const holders = (one.open ?? []).flatMap((held, at) => holderLine(held, at) ?? []);
  return [...(one.running === "none" ? [] : [LINES[one.running]]), ...holders];
};

// The machine's answers to one guard; what it is asked of anything but the
// guard's own path, tool or apps, it cannot tell.
const probesOf = (one: Draft): GuardProbesApi => ({
  processes: Effect.succeed(tableOf(one)),
  identity: (path) => {
    if (path === PATH) return Effect.succeed(deviceOf(one.device, 7));
    return Effect.succeed(path === HOME ? deviceOf(one.parentDevice, 1) : null);
  },
  newestChange: (path) =>
    Effect.succeed(
      path !== PATH || one.changedAfter === null ? null : (one.changedAfter as EpochSeconds),
    ),
  realPath: (path) =>
    Effect.succeed(path !== PATH || one.real === null ? null : (one.real as AbsolutePath)),
  openFiles: (paths) => Effect.succeed(onlyAt(paths, openOf(one))),
  // Any Xcode bundle, wherever it is, says its id; Sketchbook always does.
  bundleIdAt: (bundle) =>
    Effect.succeed(
      bundle === SKETCHBOOK
        ? SKETCHBOOK_ID
        : bundle.endsWith("Xcode.app") && one.bundleId
          ? XCODE_ID
          : null,
    ),
  installed: (ids) => Effect.succeed(sameIds(ids) ? many(one.installed, "com.x") : null),
  onPath: (tool) => Effect.succeed(tool === "git" ? one.onPath : null),
  unsynced: (paths) => Effect.succeed(onlyAt(paths, many(one.unsynced, PATH))),
  bootedSimulators: Effect.succeed(one.booted),
  medium: () => Effect.succeed(null),
});

// Production, loaded inside the history: a module that cannot load throws
// on every history.
const production = async () => {
  const [guard, guardEval, ownership, ids] = await Promise.all([
    import("../../src/engine/guard.ts"),
    import("../../src/engine/guardEval.ts"),
    import("../../src/engine/ownership.ts"),
    import("../../src/engine/ids.ts"),
  ]);
  return { guard, guardEval, ownership, ids };
};

type Production = Awaited<ReturnType<typeof production>>;

const mapOf = (code: Production, one: Draft) =>
  code.ownership.resolveOwnership(
    one.sealed
      ? [
          {
            path: HOME,
            owner: {
              driver: code.ids.DriverId.make("cloud"),
              key: code.ids.OwnerKey.make("icloud"),
              label: "iCloud",
            },
            strength: "Exact",
            evidence: [{ _tag: "Fallback" }],
            facet: null,
            boundary: "Sealed",
          },
        ]
      : [],
    [code.ids.DriverId.make("cloud")],
  );

// The guard as a stored step reads it back: encoded on the proposal, kept as
// JSON, decoded right before the step acts.
const storedGuard = (code: Production, one: Draft): Guard => {
  const decoded = Schema.decodeUnknownSync(code.guard.Guard)(encodedOf(one));
  const kept = JSON.parse(JSON.stringify(Schema.encodeSync(code.guard.Guard)(decoded)));
  return Schema.decodeUnknownSync(code.guard.Guard)(kept);
};

const verdictsOf = async (plan: Plan) => {
  const code = await production();
  return Promise.all(
    plan.guards.map(async (one) => {
      const guard = storedGuard(code, one);
      const context = {
        map: mapOf(code, one),
        home: HOME,
        running: [],
        attended: plan.attended,
      };
      const machine = Layer.succeed(code.guardEval.GuardProbes, probesOf(one));
      const [probe, verdict] = await Effect.runPromise(
        Effect.all([
          code.guardEval.evaluate(guard, context),
          code.guardEval.evaluateAll([guard], context),
        ]).pipe(Effect.provide(machine)),
      );
      if (verdict._tag === "Go") return { probe: probe._tag, go: "go", blockers: [], reasons: [] };
      const unknown = verdict.reasons.some((why) => why.startsWith("could not tell"));
      return {
        probe: probe._tag,
        verdict: verdict._tag,
        go: unknown ? "unknown" : "stop",
        blockers: (verdict.blockers ?? []).map((blocker) => [blocker.id, blocker.label]),
        reasons: verdict.reasons,
      };
    }),
  );
};

// ---- the model ------------------------------------------------------------------------

type Found = {
  readonly go: "go" | "stop" | "unknown";
  readonly blockers: ReadonlyArray<readonly [string, string]>;
  // What each reason of a stop must name.
  readonly names?: ReadonlyArray<string>;
};

const PASS: Found = { go: "go", blockers: [] };
const STOP: Found = { go: "stop", blockers: [] };
const UNKNOWN: Found = { go: "unknown", blockers: [] };

const none = (count: number | null): Found =>
  count === null ? UNKNOWN : count === 0 ? PASS : STOP;
const yes = (value: boolean | null): Found => (value === null ? UNKNOWN : value ? PASS : STOP);
const PROTECTED = (path: string) => path.includes(".ssh") || path.startsWith("/System");

// Whether the process is one of the guard's app: by its executable's name,
// by its bundle id in any case (a helper names its app's), or run from
// inside the bundle.
const hits = (match: Match, line: ProcessLine) => {
  if (match === "name") return line.name === "Xcode";
  if (match === "id") return line.args.toLowerCase().includes(XCODE_ID.toLowerCase());
  return line.args.includes(`${XCODE}/Contents/`);
};

// An app the owner can quit when the process runs from inside its bundle
// (an absolute path) and the bundle names its id; else the process itself.
// …and only when its Quit ends the process: a background helper or a tool a terminal started is
// the process itself, for the owner to deal with where it runs.
const blockerOf = (one: Draft, line: ProcessLine): readonly [string, string] => {
  const quitEnds = one.running === "app" || one.running === "helper";
  return quitEnds && one.bundleId
    ? [`app:${XCODE_ID}`, "Xcode is running"]
    : [`process:${line.name}`, `${line.name} is running`];
};

const running = (one: Draft): Found => {
  if (one.running === null) return UNKNOWN;
  if (one.running === "none") return PASS;
  const line = LINES[one.running];
  if (!hits(one.match, line)) return PASS;
  // The host is never asked to close: the step stops, saying it needs it closed, with no blocker.
  if (one.running === "host") return { go: "stop", blockers: [], names: ["needs Xcode closed"] };
  // macOS's own is no one's to end: the step stops, naming it, with no blocker (G2).
  if (one.running === "system")
    return { go: "stop", blockers: [], names: [line.name, `${line.pid}`] };
  return { go: "stop", blockers: [blockerOf(one, line)], names: [line.name, `${line.pid}`] };
};

// Held open: the owner is asked to quit the app that holds it only when every holder is an app
// they can quit (G2); held by macOS's own, the stop says macOS keeps it open.
const openHandles = (one: Draft): Found => {
  const open = openOf(one);
  if (open === null || one.open === null) return UNKNOWN;
  if (open.length === 0) return PASS;
  const names = open.flatMap((file) =>
    file.by === null ? [file.path] : [file.path, `${file.by.command} pid ${file.by.pid}`],
  );
  const listed = one.running !== null;
  const everyApp = listed && one.open.every((held) => held === "app");
  if (listed && one.open.includes("macos")) {
    return { go: "stop", blockers: [], names: [...names, "macOS keeps it open (akd)"] };
  }
  const blockers: ReadonlyArray<readonly [string, string]> = everyApp
    ? [[`app:${SKETCHBOOK_ID}`, "Sketchbook is running"]]
    : [];
  return { go: "stop", blockers, names };
};

const withNames = (found: Found, names: ReadonlyArray<string>): Found =>
  found.go === "stop" ? { ...found, names } : found;

const FOUND: Record<Draft["kind"], (one: Draft, attended: boolean) => Found> = {
  ProcessNotRunning: running,
  NotModifiedSince: (one) =>
    withNames(none(one.changedAfter === null ? null : Math.max(0, one.changedAfter - SINCE)), [
      PATH,
    ]),
  SameIdentity: (one) => (one.device === null ? UNKNOWN : one.device === 1 ? PASS : STOP),
  NotMountPoint: (one) =>
    one.device === null || one.parentDevice === null
      ? UNKNOWN
      : one.device === one.parentDevice
        ? PASS
        : withNames(STOP, [PATH]),
  NotProtected: (one) => (one.real === null ? UNKNOWN : PROTECTED(one.real) ? STOP : PASS),
  NoOpenHandles: openHandles,
  OwnerAbsent: (one) => withNames(none(one.installed), ["com.x"]),
  ToolAvailable: (one) => withNames(yes(one.onPath), ["git"]),
  NotCloudFolder: (one) => withNames(one.sealed ? STOP : PASS, [HOME]),
  CloudSynced: (one) => withNames(none(one.unsynced), [PATH]),
  NoBootedSimulator: (one) => {
    const found = none(one.booted);
    if (found.go !== "stop") return found;
    const label =
      one.booted === 1 ? "A simulator is booted" : `${one.booted} simulators are booted`;
    return { go: "stop", blockers: [["simulators", label]], names: [`${one.booted}`] };
  },
  AdminRequired: (_one, attended) => (attended ? PASS : withNames(STOP, ["root"])),
};

// What a probe that could not tell says it could not tell.
const UNTOLD: Record<Draft["kind"], string> = {
  ProcessNotRunning: "process table",
  NotModifiedSince: PATH,
  SameIdentity: PATH,
  NotMountPoint: PATH,
  NotProtected: PATH,
  NoOpenHandles: "lsof",
  OwnerAbsent: "apps",
  ToolAvailable: "git",
  NotCloudFolder: "",
  CloudSynced: "iCloud",
  NoBootedSimulator: "simulators",
  AdminRequired: "",
};

const PROBE = { go: "Pass", stop: "Fail", unknown: "Unknown" } as const;

// What one guard's probe and the verdict on it are, and what its reasons name.
const expected = (one: Draft, attended: boolean) => {
  const found = FOUND[one.kind](one, attended);
  const names = found.go === "unknown" ? [UNTOLD[one.kind]] : (found.names ?? []);
  return {
    shape: {
      probe: PROBE[found.go],
      verdict: found.go === "go" ? "Go" : "Stop",
      go: found.go,
      blockers: found.blockers,
    },
    names,
  };
};

interface Seen {
  readonly probe: string;
  readonly verdict?: string;
  readonly go: string;
  readonly blockers: ReadonlyArray<readonly [string, string]>;
  readonly reasons: ReadonlyArray<string>;
}

// The reasons of a stop name what is in the way, or what could not be told.
const namesWhatIsInTheWay = (
  seen: ReadonlyArray<Seen>,
  want: ReadonlyArray<ReturnType<typeof expected>>,
) =>
  differs(
    "verdicts",
    "G1 a stop says what is in the way (the process and its pid, each open file and who holds it, the apps still installed, the paths not synced, the tool missing, the administrator's reason), or what it could not tell",
    seen.map((one, at) => {
      const said = one.reasons.join("; ");
      const missing = (want[at]?.names ?? []).filter((name) => !said.includes(name));
      return said.includes("undefined") ? [...missing, "undefined"] : missing;
    }),
    want.map(() => []),
  );

// No ask names what the owner cannot end: macOS's own (akd holding its cache, a system daemon
// matching an app's name) and the host are never a blocker.
const asksOnlyWhatTheOwnerEnds = (plan: Plan, seen: ReadonlyArray<Seen>) =>
  differs(
    "verdicts",
    "G2 no ask names a process the owner cannot end: macOS's own daemons and the host are never asked",
    seen.flatMap((one, at) => {
      const draft = plan.guards[at];
      const unaskable = new Set(["process:akd"]);
      if (draft?.running === "system" || draft?.running === "host") unaskable.add("process:Xcode");
      return one.blockers.filter(([id]) => unaskable.has(id)).map(([id]) => id);
    }),
    [],
  );

oracleProperty<Plan, null>({
  id: "guards",
  law: {
    statement:
      "For every guard, as a stored step reads it back, and every answer of the machine, a guard lets its step go only when it passes: one that fails stops it, one whose probe could not tell stops it too, saying it could not tell, an administrator's guard never goes unattended, an app's guard fails while any process of the app runs (by its executable's name, by its bundle id in any case, from inside its bundle), what the owner can deal with (an app to quit, a process holding files, booted simulators) is its blocker, named, and a stop says what is in the way (G1); no ask names a process the owner cannot end: macOS's own processes (a daemon holding its cache open, an app of /System/Library) and the host never are, and a file held open is asked about only when every holder is an app the owner can quit, else its step is skipped, saying who holds it (G2)",
    authority:
      "owner decision 2026-12-04 (engine laws G; was docs/architecture.md, removed 2026-12-05: a process table not read or lsof timing out says nothing about whether the app is open, so only a pass runs); src/engine/guard.ts's Guard schema: what each guard names, written on the proposal and so on the stored step, and a stop with each guard's reason; src/run/step.ts (a step re-verifies right before it acts); owner report 2026-12-05 (run 1 steps 123–125, 133, 134: caches akd, geod, mediaanalysisd and amsondevicestoraged hold open, asked as if apps to close: G2)",
    limits:
      "Every guard kind with one path, judged one by one through evaluateAll after a JSON round trip of its schema; the macOS probes themselves (ps, lsof, mdfind, brctl, simctl) are tests/engine-macos.test.ts's; the protection list is sampled (.ssh, /System); a reason's words beyond what it names are free",
  },
  owns: [
    "src/engine/guardEval.ts#evaluateAll",
    "src/engine/guardEval.ts#evaluate",
    "src/engine/guard.ts#decide",
    "src/engine/guard.ts#Paths",
    "src/engine/guard.ts#Guard",
  ],
  histories: {
    arbitrary: historyArb,
    runs: 600,
    fixedSeeds: [1, 2],
    fixed: [
      {
        // Changed at the very time it was planned on: not since.
        name: "changed exactly when planned",
        history: {
          attended: false,
          guards: [
            {
              kind: "NotModifiedSince",
              match: "name",
              running: null,
              bundleId: false,
              changedAfter: 100,
              device: null,
              parentDevice: null,
              real: null,
              open: null,
              installed: null,
              onPath: null,
              sealed: false,
              unsynced: null,
              booted: null,
            },
          ],
        },
      },
    ],
  },
  model: () => null,
  driver: recording(async (plan: Plan, observe) => observe("verdicts", await verdictsOf(plan))),
  check: (plan, observations): Verdict => {
    const thrown = thrownVerdict(observations);
    if (thrown !== null) return thrown;
    const want = plan.guards.map((one) => expected(one, plan.attended));
    const seen = (observations[0]?.value ?? []) as ReadonlyArray<Seen>;
    return (
      differs(
        "verdicts",
        "G1 only a guard's pass lets a step go; could not tell stops it; the owner's blockers are named",
        seen.map(({ probe, verdict, go, blockers }) => ({
          probe,
          verdict: verdict ?? "Go",
          go,
          blockers,
        })),
        want.map((one) => one.shape),
      ) ??
      asksOnlyWhatTheOwnerEnds(plan, seen) ??
      namesWhatIsInTheWay(seen, want) ??
      pass
    );
  },
});
