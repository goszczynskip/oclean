// Where bytes live (laws M1–M4, owner decision 2026-12-08): every path has a medium, decided from
// the mount table alone; no driver plans or acts on a medium it does not declare, nor an effect on
// one it cannot act on; a folder of a medium no active driver works on is never read and is
// reported once; a step whose paths moved to another medium (or mount) since it was planned stops.
// Generated over mount tables as `mount` prints them on a Mac: OrbStack's NFS share in the home
// folder, CoreDevice's DeviceFS, a NAS's SMB share, a USB stick, a read-only disk image, a macFUSE
// mount, a simulator runtime's sealed volume, a second APFS volume in the home folder and a file
// system nobody knows, each there or not, at planning and at acting; iCloud Drive's and
// CloudStorage's folders are File Provider's.
import { type Arbitrary, constantFrom, record, subarray } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { Effect, Layer } from "effect";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { AbsolutePath, EpochSeconds } from "../../src/domain/primitives.ts";
import { isAtOrUnder } from "../../src/domain/paths.ts";
import type { Medium, MountTable } from "../../src/domain/medium.ts";
import type { ActionProposal } from "../../src/engine/action.ts";
import type { GuardProbesApi } from "../../src/engine/guardEval.ts";

const HOME = "/Users/h";
const LIB = `${HOME}/Library`;

// ---- the mount tables --------------------------------------------------------------------------

// Always there: the sealed system volume, its data volume (where firmlinks lead), devfs.
const BASE = [
  "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
  "devfs on /dev (devfs, local, nobrowse)",
  "/dev/disk3s6 on /System/Volumes/VM (apfs, local, noexec, journaled, noatime, nobrowse)",
  "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)",
  "map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)",
];

// What may be mounted, as `mount` prints it, where, and its medium in the owner's words.
const MOUNTS = {
  orbstack: {
    line: `orbstack:/ on ${HOME}/OrbStack (nfs, nodev, nosuid, mounted by h)`,
    at: `${HOME}/OrbStack`,
    medium: "VmShare",
    readOnly: false,
  },
  deviceFS: {
    line: `devices -- file://${LIB}/Containers/com.apple.CoreDevice.CoreDeviceService/Data/ on ${LIB}/Developer/CoreDevice/DeviceFS (devicefs, local, nodev, nosuid, noowners, noatime, quarantine, nobrowse, fskit, mounted by h)`,
    at: `${LIB}/Developer/CoreDevice/DeviceFS`,
    medium: "Virtual",
    readOnly: false,
  },
  smb: {
    line: "//h@nas._smb._tcp.local/share on /Volumes/share (smbfs, nodev, nosuid, mounted by h)",
    at: "/Volumes/share",
    medium: "Network",
    readOnly: false,
  },
  usb: {
    line: "/dev/disk4s1 on /Volumes/USB (exfat, local, nodev, nosuid, noowners)",
    at: "/Volumes/USB",
    medium: "Removable",
    readOnly: false,
  },
  image: {
    line: "/dev/disk5s1 on /Volumes/Installer (hfs, local, nodev, nosuid, read-only, noowners, quarantine, mounted by h)",
    at: "/Volumes/Installer",
    medium: "Removable",
    readOnly: true,
  },
  fuse: {
    line: `h@host:/ on ${HOME}/remote (macfuse, nodev, nosuid, synchronous, mounted by h)`,
    at: `${HOME}/remote`,
    medium: "Virtual",
    readOnly: false,
  },
  runtime: {
    line: "/dev/disk6s1 on /Library/Developer/CoreSimulator/Volumes/iOS_23C54 (apfs, sealed, local, nodev, nosuid, read-only, journaled, noatime, nobrowse)",
    at: "/Library/Developer/CoreSimulator/Volumes/iOS_23C54",
    medium: "System",
    readOnly: true,
  },
  work: {
    line: `/dev/disk7s1 on ${HOME}/Work (apfs, local, journaled)`,
    at: `${HOME}/Work`,
    medium: "Local",
    readOnly: false,
  },
  odd: {
    line: `odd on ${HOME}/odd (oddfs, local)`,
    at: `${HOME}/odd`,
    medium: "Unknown",
    readOnly: false,
  },
} as const satisfies Record<
  string,
  { line: string; at: string; medium: Medium; readOnly: boolean }
>;

type MountKey = keyof typeof MOUNTS;
const MOUNT_KEYS = Object.keys(MOUNTS) as Array<MountKey>;

// The paths asked about, each with its medium when no mount is over it (a plain folder there).
const PATHS = [
  { path: `${HOME}/Workspace/a`, plain: "Local" },
  { path: `${HOME}/OrbStack/docker`, plain: "Local" },
  { path: `${LIB}/Developer/CoreDevice/DeviceFS/x`, plain: "Local" },
  { path: "/Volumes/share/x", plain: "Local" },
  { path: "/Volumes/USB/x", plain: "Local" },
  { path: "/Volumes/Installer/x", plain: "Local" },
  { path: `${HOME}/remote/x`, plain: "Local" },
  { path: "/Library/Developer/CoreSimulator/Volumes/iOS_23C54/x", plain: "Local" },
  { path: `${HOME}/Work/x`, plain: "Local" },
  { path: `${HOME}/odd/x`, plain: "Local" },
  { path: `${LIB}/Mobile Documents/com~apple~CloudDocs/f`, plain: "FileProvider" },
  { path: `${LIB}/CloudStorage/Dropbox/d`, plain: "FileProvider" },
  { path: "/usr/bin/x", plain: "System" },
  { path: "/var/folders/ab/T/x", plain: "Local" },
  { path: "/Applications/X.app", plain: "Local" },
] as const satisfies ReadonlyArray<{ path: string; plain: Medium }>;

const DRIVERS = [
  "docker",
  "xcode",
  "homebrew",
  "appleData",
  "repos",
  "archives",
  "packageManagers",
  "runtimes",
  "models",
  "devToolData",
  "appFootprint",
  "cloud",
  "downloads",
  "residual",
] as const;

const EFFECTS = ["Trash", "Evict", "ToolCommand", "ReportOnly"] as const;

interface Plan {
  readonly planned: ReadonlyArray<MountKey>;
  readonly acting: ReadonlyArray<MountKey>;
  readonly path: (typeof PATHS)[number]["path"];
  readonly driver: (typeof DRIVERS)[number];
  readonly effect: (typeof EFFECTS)[number];
  readonly active: ReadonlyArray<(typeof DRIVERS)[number]>;
}

const historyArb: Arbitrary<Plan> = record({
  planned: subarray(MOUNT_KEYS),
  acting: subarray(MOUNT_KEYS),
  path: constantFrom(...PATHS.map((one) => one.path)),
  driver: constantFrom(...DRIVERS),
  effect: constantFrom(...EFFECTS),
  active: subarray([...DRIVERS], { minLength: 1 }),
});

const mountText = (keys: ReadonlyArray<MountKey>) =>
  [...BASE, ...keys.map((key) => MOUNTS[key].line)].join("\n");

// ---- the model: the owner's words ---------------------------------------------------------------

// Where each driver works: the cloud driver in File Provider's folders and on this disk, every other
// one on this disk only. Nobody on a network, a VM's share, a made-up, the system's or an unknown
// file system, nor on an external disk.
const worksOn = (driver: string): ReadonlyArray<Medium> =>
  driver === "cloud" ? ["FileProvider", "Local"] : ["Local"];

// What each effect needs: the Trash (or a deletion) a writable disk with a Trash, this one or an
// external one; an eviction File Provider; a tool's command a disk; a report nothing.
const effectNeeds = (effect: (typeof EFFECTS)[number], medium: Medium, readOnly: boolean) => {
  if (effect === "ReportOnly") return true;
  if (effect === "Evict") return medium === "FileProvider" && !readOnly;
  if (effect === "ToolCommand") return medium === "Local" || medium === "Removable";
  return (medium === "Local" || medium === "Removable") && !readOnly;
};

// The mount over a path, of those there.
const mountOver = (keys: ReadonlyArray<MountKey>, path: string) =>
  keys.find((key) => isAtOrUnder(path, MOUNTS[key].at)) ?? null;

const modelMedium = (keys: ReadonlyArray<MountKey>, path: string) => {
  const key = mountOver(keys, path);
  const plain = PATHS.find((one) => one.path === path)?.plain ?? "Local";
  // The system volume is sealed, read-only.
  return key === null
    ? { medium: plain as Medium, readOnly: plain === "System", at: null }
    : { medium: MOUNTS[key].medium as Medium, readOnly: MOUNTS[key].readOnly, at: MOUNTS[key].at };
};

// ---- production ---------------------------------------------------------------------------------

const tableOf = async (keys: ReadonlyArray<MountKey>): Promise<MountTable> => {
  const { mountLineCandidates } = await import("../../src/domain/mountLines.ts");
  const { localTable } = await import("../../src/system/Places.ts");
  const mounts = mountText(keys)
    .split("\n")
    .flatMap((line) => mountLineCandidates(line).slice(0, 1));
  return {
    ...localTable(HOME),
    mounts,
    firmlinks: ["/Users", "/Applications", "/Library", "/private", "/opt", "/Volumes"].map((one) =>
      AbsolutePath.make(one),
    ),
    aliases: new Map([
      [AbsolutePath.make("/var"), AbsolutePath.make("/private/var")],
      [AbsolutePath.make("/tmp"), AbsolutePath.make("/private/tmp")],
    ]),
  };
};

// Every folder the paths name, and each mount point: what a walk from the roots finds.
const folders = [
  ...new Set(
    [...PATHS.map((one) => one.path), ...MOUNT_KEYS.map((key) => MOUNTS[key].at)].flatMap((path) =>
      path
        .split("/")
        .slice(1)
        .map((_, index, parts) => `/${parts.slice(0, index + 1).join("/")}`),
    ),
  ),
];

const ROOTS = [HOME, "/Volumes", "/Library/Developer"].map((one) => AbsolutePath.make(one));

const drive = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const { mediumOf } = await import("../../src/domain/medium.ts");
  const { placesOver } = await import("../../src/system/Places.ts");
  const { refusal } = await import("../../src/engine/refusal.ts");
  const { resolveOwnership } = await import("../../src/engine/ownership.ts");
  const { withMedium } = await import("../../src/engine/mediumGuard.ts");
  const { evaluate, GuardProbes } = await import("../../src/engine/guardEval.ts");
  const { walkedMedia } = await import("../../src/engine/drivers/manifest.ts");
  const { Disk } = await import("../../src/system/Disk.ts");
  const { Places } = await import("../../src/system/Places.ts");
  const { hostOver } = await import("../../src/engine/host.ts");
  const { DriverId, OwnerKey, ActionId, ActionKind } = await import("../../src/engine/ids.ts");
  const planned = await tableOf(plan.planned);
  const acting = await tableOf(plan.acting);
  const path = AbsolutePath.make(plan.path);
  const home = AbsolutePath.make(HOME);

  // M1
  const at = mediumOf(planned, path);
  observe("medium", { medium: at.medium, readOnly: at.readOnly });

  // M2: the path is the proposal's owner's, nothing else in the way.
  const owner = { driver: DriverId.make(plan.driver), key: OwnerKey.make("k"), label: plan.driver };
  const effects = {
    Trash: { _tag: "Trash", paths: [path] },
    Evict: { _tag: "Evict", paths: [path] },
    ToolCommand: { _tag: "ToolCommand", argv: ["tool", "clean"], cwd: null },
    ReportOnly: { _tag: "ReportOnly", hint: "look", open: null },
  } as const;
  const proposal: ActionProposal = {
    id: ActionId.make("a"),
    owner,
    kind: ActionKind.make("K"),
    targets: [path],
    effect: effects[plan.effect],
    risk: "Low",
    regenerates: "Rebuilt",
    frees: { _tag: "Unknown" },
    facts: {},
    guards: [],
    consent: "Required",
    why: "",
  };
  const claim = {
    path,
    owner,
    strength: "Exact",
    evidence: [{ _tag: "Fallback" }],
    facet: null,
    boundary: null,
  } as const;
  const map = resolveOwnership([claim], [DriverId.make(plan.driver)]);
  const sheltered = { home, running: [] };
  observe(
    "refusal",
    refusal(proposal, map, sheltered, (one) => mediumOf(planned, one)),
  );

  // M3: walks over the folders, with the active drivers' media walked.
  const asked: Array<string> = [];
  const directory = { kind: "directory", size: 0, blocks: 0, dev: 1, ino: 1 } as const;
  const times = { mtimeMs: 0, ctimeMs: 0, atimeMs: 0 };
  const port = {
    table: async () => planned,
    list: async (dir: string) => {
      asked.push(dir);
      return folders
        .filter((one) => one.startsWith(`${dir}/`) && !one.slice(dir.length + 1).includes("/"))
        .map((one) => ({ name: one.slice(dir.length + 1), folder: true }));
    },
    stat: async (one: string) => {
      asked.push(one);
      if (!folders.includes(one)) throw Object.assign(new Error("gone"), { code: "ENOENT" });
      return { ...directory, ...times };
    },
    realPath: async (one: string) => (asked.push(one), one),
    readText: async (one: string) => {
      asked.push(one);
      throw Object.assign(new Error("gone"), { code: "ENOENT" });
    },
  };
  const walked = walkedMedia(plan.active);
  const places = placesOver(port, planned, { home, walked });
  const layer = Layer.succeed(Places, places);
  await Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* Disk).findRepos(ROOTS, new Set());
    }).pipe(Effect.provide(Disk.Live.pipe(Layer.provide(layer)))),
  );
  const host = hostOver(home, null, places);
  await Effect.runPromise(host.newestChange(home));
  await Effect.runPromise(host.list(path));
  const first = await Effect.runPromise(places.skipped);
  const again = await Effect.runPromise(places.skipped);
  observe("walk", { asked, skipped: first, again, walked: [...walked] });

  // M4: the step planned on the first table acts on the second.
  const guarded = withMedium(proposal, (one) => mediumOf(planned, one));
  const guard = guarded.guards.find((one) => one._tag === "SameMedium");
  const unasked = Effect.die("not asked");
  const probes: GuardProbesApi = {
    processes: unasked,
    identity: () => unasked,
    newestChange: () => unasked,
    realPath: () => unasked,
    openFiles: () => unasked,
    bundleIdAt: () => unasked,
    installed: () => unasked,
    onPath: () => unasked,
    unsynced: () => unasked,
    bootedSimulators: unasked,
    medium: (one) => Effect.succeed(mediumOf(acting, one)),
  };
  const probe =
    guard === undefined
      ? null
      : await Effect.runPromise(
          evaluate(guard, { map, home, running: [], attended: true }).pipe(
            Effect.provide(Layer.succeed(GuardProbes, probes)),
          ),
        );
  observe("act", probe === null ? null : probe._tag);
  void EpochSeconds;
};

// ---- the laws -----------------------------------------------------------------------------------

type Observations = ReadonlyArray<{ checkpoint: string; value: unknown }>;

const seen = (observations: Observations, checkpoint: string): unknown =>
  observations.find((one) => one.checkpoint === checkpoint)?.value;

// The mounts a walk from the roots meets whose medium no active driver works on.
const unwalkedMet = (plan: Plan, walked: ReadonlyArray<string>) =>
  plan.planned
    .filter((key) => !walked.includes(MOUNTS[key].medium))
    .filter((key) => ROOTS.some((root) => isAtOrUnder(MOUNTS[key].at, root)))
    .map((key) => MOUNTS[key].at);

const check = (plan: Plan, observations: Observations): Verdict => {
  const expected = modelMedium(plan.planned, plan.path);
  const medium = seen(observations, "medium") as { medium: Medium; readOnly: boolean };
  const reason = seen(observations, "refusal") as string | null;
  const allowed =
    worksOn(plan.driver).includes(expected.medium) &&
    effectNeeds(plan.effect, expected.medium, expected.readOnly);
  const walk = seen(observations, "walk") as {
    asked: ReadonlyArray<string>;
    skipped: ReadonlyArray<{ path: string; reason: string }>;
    again: ReadonlyArray<{ path: string; reason: string }>;
    walked: ReadonlyArray<string>;
  };
  const unwalked = plan.planned.filter((key) => !walk.walked.includes(MOUNTS[key].medium));
  const later = modelMedium(plan.acting, plan.path);
  const moved = later.medium !== expected.medium || later.at !== expected.at;
  const met = unwalkedMet(plan, walk.walked);
  return (
    differs(
      "medium",
      "M1 every path has a medium, from the mount table: the deepest mount over it, File Provider's folders, else this disk (the system volume's own paths the system's)",
      medium,
      { medium: expected.medium, readOnly: expected.readOnly },
    ) ??
    differs(
      "refusal",
      "M2 a proposal is refused, saying where the path is, exactly when its driver does not work on the path's medium or its effect cannot act there",
      reason !== null && reason.includes(" is on "),
      !allowed,
    ) ??
    differs(
      "walk",
      "M3 no walk reads anything on a mount whose medium no active driver works on",
      walk.asked.filter((path) => unwalked.some((key) => isAtOrUnder(path, MOUNTS[key].at))),
      [],
    ) ??
    differs(
      "walk",
      "M3 each such mount a walk met is reported skipped, once, saying what it is",
      met
        .toSorted()
        .map((path) => [
          path,
          walk.skipped.filter((one) => one.path === path).length,
          walk.skipped.find((one) => one.path === path)?.reason.endsWith("no driver works there"),
        ]),
      met.toSorted().map((path) => [path, 1, true]),
    ) ??
    differs(
      "walk",
      "M3 a place is reported once however often it is asked",
      walk.again,
      walk.skipped,
    ) ??
    differs(
      "act",
      "M4 a step that acts stops when a path is on another medium or mount than when it was planned, and only then",
      seen(observations, "act"),
      plan.effect === "ReportOnly" ? null : moved ? "Fail" : "Pass",
    ) ??
    pass
  );
};

const FIXED: ReadonlyArray<{ readonly name: string; readonly history: Plan }> = [
  {
    name: "OrbStack's share in the home folder: never walked, reported, nothing planned there",
    history: {
      planned: ["orbstack"],
      acting: ["orbstack"],
      path: `${HOME}/OrbStack/docker`,
      driver: "residual",
      effect: "ReportOnly",
      active: [...DRIVERS],
    },
  },
  {
    name: "an iCloud Drive file evicted by the cloud driver",
    history: {
      planned: [],
      acting: [],
      path: `${LIB}/Mobile Documents/com~apple~CloudDocs/f`,
      driver: "cloud",
      effect: "Evict",
      active: ["cloud", "repos"],
    },
  },
  {
    name: "a cache trashed in iCloud Drive by another driver",
    history: {
      planned: [],
      acting: [],
      path: `${LIB}/Mobile Documents/com~apple~CloudDocs/f`,
      driver: "devToolData",
      effect: "Trash",
      active: [...DRIVERS],
    },
  },
  {
    name: "a repository on an external disk is not planned",
    history: {
      planned: ["usb"],
      acting: ["usb"],
      path: "/Volumes/USB/x",
      driver: "repos",
      effect: "Trash",
      active: ["repos"],
    },
  },
  {
    name: "the folder of an unmounted share was planned, the share mounted since: the step stops",
    history: {
      planned: [],
      acting: ["orbstack"],
      path: `${HOME}/OrbStack/docker`,
      driver: "devToolData",
      effect: "Trash",
      active: [...DRIVERS],
    },
  },
  {
    name: "an unknown file system is never walked",
    history: {
      planned: ["odd", "deviceFS", "fuse"],
      acting: [],
      path: `${HOME}/odd/x`,
      driver: "residual",
      effect: "ReportOnly",
      active: ["residual"],
    },
  },
  {
    name: "a path through /var leads to the data volume",
    history: {
      planned: [],
      acting: [],
      path: "/var/folders/ab/T/x",
      driver: "packageManagers",
      effect: "Trash",
      active: ["packageManagers"],
    },
  },
];

oracleProperty<Plan, null>({
  id: "medium",
  law: {
    statement:
      "For every mount table (OrbStack's share, DeviceFS, an SMB share, a USB stick, a read-only image, macFUSE, a simulator runtime, a second APFS volume, an unknown file system, each there or not) every path has a medium (M1); a proposal is refused, saying where, exactly when its driver does not work on that medium or its effect cannot act there (M2); no walk reads anything on a mount no active driver works on, and each one met is reported skipped once (M3); a step stops when a path's medium or mount changed between planning and acting, and only then (M4)",
    authority:
      "owner decision 2026-12-08 (media: Local, Network, VmShare, FileProvider, Virtual, System, Removable, Unknown; drivers declare theirs, effects what they need; walks only into active drivers' media; act-time re-check); owner report 2026-12-08 (~/OrbStack's NFS share timed out and failed the measurement)",
    limits:
      "Fixed mount shapes over one home; File Provider's folders by path (iCloud Drive's, CloudStorage's), Desktop and Documents' links are tests/host-errors.test.ts's and Places.ts's; time-outs and errors inside a walk are tests/host-errors.test.ts's (F1, F2); a medium's protection words are tests/engine-guards.test.ts's",
  },
  owns: [
    "src/domain/medium.ts#mediumOf",
    "src/domain/medium.ts#mediumOfMount",
    "src/domain/medium.ts#effectRefusal",
    "src/engine/refusal.ts#refusal",
    "src/engine/mediumGuard.ts#withMedium",
    "src/system/Places.ts#placesOver",
  ],
  histories: { arbitrary: historyArb, runs: 400, fixedSeeds: [1, 2], fixed: FIXED },
  model: () => null,
  driver: recording(drive),
  check: (history, observations) => thrownVerdict(observations) ?? check(history, observations),
});
