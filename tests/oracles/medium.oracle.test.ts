// Where bytes live (laws M1–M5, owner decisions 2026-12-08): every path has a medium, decided from
// the mount table alone; no driver plans or acts outside where it scans (the media its config
// section chose, else its defaults, and the mounts it named, never beyond what it supports), nor an
// effect on a medium it cannot act on; a folder no active driver scans is never read and is
// reported once, saying what to add; a walk run for one driver reads nothing on a mount it does not
// scan, whatever another driver names; a step whose paths moved to another medium (or mount) since
// it was planned stops.
// Generated over mount tables as `mount` prints them on a Mac: OrbStack's NFS share in the home
// folder, CoreDevice's DeviceFS, a NAS's SMB share, a USB stick, a read-only disk image, a macFUSE
// mount, a simulator runtime's sealed volume, a second APFS volume in the home folder and a file
// system nobody knows, each there or not, at planning and at acting; iCloud Drive's and
// CloudStorage's folders are File Provider's; the repositories' and the cloud's sections choosing
// any media (some they do not support: the run keeps within what they do) and naming any mounts.
import { dirname } from "node:path";
import { type Arbitrary, constantFrom, option, record, subarray } from "fast-check";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { Effect, Layer } from "effect";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import {
  folders,
  ALL_MEDIA,
  HOME,
  LIB,
  mediumOnly,
  modelMedium,
  MOUNT_KEYS,
  type MountKey,
  mountOver,
  MOUNTS,
  PATHS,
  ROOTS,
  tableOf,
} from "../support/oracle/mounts.ts";
import { AbsolutePath } from "../../src/domain/primitives.ts";
import { isAtOrUnder } from "../../src/domain/paths.ts";
import type { Medium } from "../../src/domain/medium.ts";
import type { ConfigFile } from "../../src/domain/configFile.ts";
import type { ActionProposal } from "../../src/engine/action.ts";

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

// A section's choice: its `media` (null: left out) and the mounts it names.
interface Choice {
  readonly media: ReadonlyArray<Medium> | null;
  readonly mounts: ReadonlyArray<MountKey>;
}

interface Plan {
  readonly planned: ReadonlyArray<MountKey>;
  readonly acting: ReadonlyArray<MountKey>;
  readonly path: (typeof PATHS)[number]["path"];
  readonly driver: (typeof DRIVERS)[number];
  readonly effect: (typeof EFFECTS)[number];
  readonly active: ReadonlyArray<(typeof DRIVERS)[number]>;
  readonly repos: Choice;
  readonly cloud: Choice;
}

const choiceArb: Arbitrary<Choice> = record({
  media: option(subarray([...ALL_MEDIA]), { nil: null }),
  mounts: subarray(MOUNT_KEYS, { maxLength: 3 }),
});

const historyArb: Arbitrary<Plan> = record({
  planned: subarray(MOUNT_KEYS),
  acting: subarray(MOUNT_KEYS),
  path: constantFrom(...PATHS.map((one) => one.path)),
  driver: constantFrom(...DRIVERS),
  effect: constantFrom(...EFFECTS),
  active: subarray([...DRIVERS], { minLength: 1 }),
  repos: choiceArb,
  cloud: choiceArb,
});

const DEFAULTS: Choice = { media: null, mounts: [] };

// A section's choice as the owner writes it in config.json (`~/` for the home folder's mounts).
const written = (choice: Choice) => ({
  ...(choice.media === null ? {} : { media: choice.media }),
  mounts: choice.mounts.map((key) => MOUNTS[key].at.replace(`${HOME}/`, "~/")),
});

// ---- the model: the owner's words ---------------------------------------------------------------

// What each driver supports: the repositories on this disk, an external one, a file server's and a
// VM's share; the cloud driver in File Provider's folders and on this disk; every other one on
// this disk only. Nobody on a made-up, the system's or an unknown file system.
const supports = (driver: string): ReadonlyArray<Medium> =>
  driver === "repos"
    ? ["Local", "Removable", "Network", "VmShare"]
    : driver === "cloud"
      ? ["FileProvider", "Local"]
      : ["Local"];

// What each scans when its section says nothing: the cloud driver File Provider's folders, every
// other one this disk.
const defaults = (driver: string): ReadonlyArray<Medium> =>
  driver === "cloud" ? ["FileProvider"] : ["Local"];

// The section's choice of a driver; the others choose nothing.
const choiceOf = (plan: Plan, driver: string): Choice =>
  driver === "repos" ? plan.repos : driver === "cloud" ? plan.cloud : DEFAULTS;

// What each effect needs: the Trash (or a deletion) a writable disk with a Trash, this one or an
// external one; an eviction File Provider; a tool's command a disk; a report nothing.
const effectNeeds = (effect: (typeof EFFECTS)[number], medium: Medium, readOnly: boolean) => {
  if (effect === "ReportOnly") return true;
  if (effect === "Evict") return medium === "FileProvider" && !readOnly;
  if (effect === "ToolCommand") return medium === "Local" || medium === "Removable";
  return (medium === "Local" || medium === "Removable") && !readOnly;
};

// Whether the driver scans the path (law M2): within what it supports, on a medium it chose (its
// section's, else its defaults), or at or under a mount it named and on that mount's medium.
const scansModel = (plan: Plan, driver: string, keys: ReadonlyArray<MountKey>, path: string) => {
  if (!plan.active.some((one) => one === driver)) return false;
  const here = modelMedium(keys, path);
  if (!supports(driver).includes(here.medium)) return false;
  const choice = choiceOf(plan, driver);
  if ((choice.media ?? defaults(driver)).includes(here.medium)) return true;
  return choice.mounts.some((key) => {
    const named = modelMedium(keys, MOUNTS[key].at);
    return (
      isAtOrUnder(path, MOUNTS[key].at) && named.medium === here.medium && named.at === here.at
    );
  });
};

// Some active driver scans it: where the walker goes.
const anyScans = (plan: Plan, keys: ReadonlyArray<MountKey>, path: string) =>
  plan.active.some((driver) => scansModel(plan, driver, keys, path));

const drive = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const { mediumOf } = await import("../../src/domain/medium.ts");
  const { placesOver } = await import("../../src/system/Places.ts");
  const { refusal } = await import("../../src/engine/refusal.ts");
  const { resolveOwnership } = await import("../../src/engine/ownership.ts");
  const { withMedium } = await import("../../src/engine/mediumGuard.ts");
  const { evaluate, GuardProbes } = await import("../../src/engine/guardEval.ts");
  const { scansOf } = await import("../../src/domain/driverMedia.ts");
  const { expand } = await import("../../src/domain/config.ts");
  const { Disk } = await import("../../src/system/Disk.ts");
  const { Places, walkingAs } = await import("../../src/system/Places.ts");
  const { hostOver } = await import("../../src/engine/host.ts");
  const { DriverId, OwnerKey, ActionId, ActionKind } = await import("../../src/engine/ids.ts");
  const planned = await tableOf(plan.planned);
  const acting = await tableOf(plan.acting);
  const path = AbsolutePath.make(plan.path);
  const home = AbsolutePath.make(HOME);
  const file = { repos: written(plan.repos), cloud: written(plan.cloud) } as unknown as ConfigFile;
  const scans = scansOf(file, expand(home)).filter((scan) =>
    plan.active.some((one) => one === scan.driver),
  );
  observe(
    "chosen",
    scans.filter((scan) => !scan.media.every((medium) => scan.supports.includes(medium))),
  );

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
  const where = {
    mediumOf: (one: string) => mediumOf(planned, one),
    scanOf: (driver: string) => scans.find((scan) => scan.driver === driver) ?? null,
  };
  observe("refusal", refusal(proposal, map, sheltered, where));

  // M3: walks over the folders, where the active drivers scan; M5: one for the repositories, one
  // for the residual (where it is active).
  const asked: Array<string> = [];
  const listed: Array<string> = [];
  const directory = { kind: "directory", size: 0, blocks: 0, dev: 1, ino: 1 } as const;
  const times = { mtimeMs: 0, ctimeMs: 0, atimeMs: 0 };
  const port = {
    table: async () => planned,
    list: async (dir: string) => {
      asked.push(dir);
      listed.push(dir);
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
  const places = placesOver(port, planned, { home, scans });
  const layer = Layer.succeed(Places, places);
  const before = asked.length;
  await Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* Disk).findRepos(ROOTS, new Set());
    }).pipe(walkingAs("repos"), Effect.provide(Disk.Live.pipe(Layer.provide(layer)))),
  );
  const byRepos = asked.slice(before);
  const host = hostOver(home, null, places);
  const fromHome = asked.length;
  await Effect.runPromise(host.newestChange(home).pipe(walkingAs("residual")));
  const byResidual = asked.slice(fromHome);
  await Effect.runPromise(host.list(path));
  const first = await Effect.runPromise(places.skipped);
  const again = await Effect.runPromise(places.skipped);
  observe("walk", { asked, listed, skipped: first, again, byRepos, byResidual });

  // M4: the step planned on the first table acts on the second.
  const guarded = withMedium(proposal, (one) => mediumOf(planned, one));
  const guard = guarded.guards.find((one) => one._tag === "SameMedium");
  const probes = mediumOnly((one) => mediumOf(acting, one));
  const probe =
    guard === undefined
      ? null
      : await Effect.runPromise(
          evaluate(guard, { map, home, running: [], attended: true }).pipe(
            Effect.provide(Layer.succeed(GuardProbes, probes)),
          ),
        );
  observe("act", probe === null ? null : probe._tag);
};

// ---- the laws -----------------------------------------------------------------------------------

type Observations = ReadonlyArray<{ checkpoint: string; value: unknown }>;

const seen = (observations: Observations, checkpoint: string): unknown =>
  observations.find((one) => one.checkpoint === checkpoint)?.value;

// The mounts no active driver scans.
const unscanned = (plan: Plan) =>
  plan.planned.filter((key) => !anyScans(plan, plan.planned, MOUNTS[key].at));

// Those a walk met: it listed the folder they are in.
const unscannedMet = (plan: Plan, listed: ReadonlyArray<string>) =>
  unscanned(plan)
    .filter((key) => listed.includes(dirname(MOUNTS[key].at)))
    .map((key) => MOUNTS[key].at);

// What a walk run for the driver read on a mount the driver does not scan.
const strayed = (plan: Plan, driver: string, asked: ReadonlyArray<string>) =>
  asked.filter((path) => {
    const key = mountOver(plan.planned, path);
    return key !== null && !scansModel(plan, driver, plan.planned, MOUNTS[key].at);
  });

const check = (plan: Plan, observations: Observations): Verdict => {
  const expected = modelMedium(plan.planned, plan.path);
  const medium = seen(observations, "medium") as { medium: Medium; readOnly: boolean };
  const reason = seen(observations, "refusal") as string | null;
  const allowed =
    scansModel(plan, plan.driver, plan.planned, plan.path) &&
    effectNeeds(plan.effect, expected.medium, expected.readOnly);
  const walk = seen(observations, "walk") as {
    asked: ReadonlyArray<string>;
    listed: ReadonlyArray<string>;
    skipped: ReadonlyArray<{ path: string; reason: string }>;
    again: ReadonlyArray<{ path: string; reason: string }>;
    byRepos: ReadonlyArray<string>;
    byResidual: ReadonlyArray<string>;
  };
  const later = modelMedium(plan.acting, plan.path);
  const moved = later.medium !== expected.medium || later.at !== expected.at;
  const met = unscannedMet(plan, walk.listed);
  return (
    differs(
      "medium",
      "M1 every path has a medium, from the mount table: the deepest mount over it, File Provider's folders, else this disk (the system volume's own paths the system's)",
      medium,
      { medium: expected.medium, readOnly: expected.readOnly },
    ) ??
    differs(
      "chosen",
      "M2 what a driver scans is within what it supports, whatever its section names",
      seen(observations, "chosen"),
      [],
    ) ??
    differs(
      "refusal",
      "M2 a proposal is refused, saying where the path is, exactly when its driver does not scan it (not active, a medium it did not choose nor on a mount it named, or one it does not support) or its effect cannot act there",
      reason !== null && reason.includes(" is on "),
      !allowed,
    ) ??
    differs(
      "walk",
      "M3 no walk reads anything on a mount no active driver scans",
      walk.asked.filter((path) => unscanned(plan).some((key) => isAtOrUnder(path, MOUNTS[key].at))),
      [],
    ) ??
    differs(
      "walk",
      "M3 each such mount a walk met (it listed the folder it is in) is reported skipped, once, saying no driver scans it",
      met
        .toSorted()
        .map((path) => [
          path,
          walk.skipped.filter((one) => one.path === path).length,
          walk.skipped.find((one) => one.path === path)?.reason.includes(": no driver "),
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
      "walk",
      "M5 a walk run for a driver reads nothing on a mount that driver does not scan, whatever mounts or media another driver names",
      {
        repos: strayed(plan, "repos", walk.byRepos),
        residual: strayed(plan, "residual", walk.byResidual),
      },
      { repos: [], residual: [] },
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
      repos: DEFAULTS,
      cloud: DEFAULTS,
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
      repos: DEFAULTS,
      cloud: DEFAULTS,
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
      repos: DEFAULTS,
      cloud: DEFAULTS,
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
      repos: DEFAULTS,
      cloud: DEFAULTS,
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
      repos: DEFAULTS,
      cloud: DEFAULTS,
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
      repos: DEFAULTS,
      cloud: DEFAULTS,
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
      repos: DEFAULTS,
      cloud: DEFAULTS,
    },
  },
  {
    name: "a repository on an external disk the repositories' section chose is planned",
    history: {
      planned: ["usb"],
      acting: ["usb"],
      path: "/Volumes/USB/x",
      driver: "repos",
      effect: "Trash",
      active: ["repos"],
      repos: { media: ["Local", "Removable"], mounts: [] },
      cloud: DEFAULTS,
    },
  },
  {
    name: "OrbStack's share named by the repositories only: they report there, the residual never walks it",
    history: {
      planned: ["orbstack"],
      acting: ["orbstack"],
      path: `${HOME}/OrbStack/docker`,
      driver: "repos",
      effect: "ReportOnly",
      active: [...DRIVERS],
      repos: { media: null, mounts: ["orbstack"] },
      cloud: DEFAULTS,
    },
  },
  {
    name: "a repository on a NAS the repositories scan is never trashed there",
    history: {
      planned: ["smb"],
      acting: ["smb"],
      path: "/Volumes/share/x",
      driver: "repos",
      effect: "Trash",
      active: ["repos", "residual"],
      repos: { media: ["Local", "Network"], mounts: [] },
      cloud: DEFAULTS,
    },
  },
  {
    name: "the cloud's section asks for the system volume and DeviceFS: it scans neither",
    history: {
      planned: ["runtime", "deviceFS"],
      acting: ["runtime", "deviceFS"],
      path: "/Library/Developer/CoreSimulator/Volumes/iOS_23C54/x",
      driver: "cloud",
      effect: "ReportOnly",
      active: ["cloud", "residual"],
      repos: DEFAULTS,
      cloud: { media: ["System", "Virtual"], mounts: ["runtime", "deviceFS"] },
    },
  },
  {
    name: "Google Drive's cache on this disk: the cloud driver by default does not plan there",
    history: {
      planned: [],
      acting: [],
      path: `${HOME}/Workspace/a`,
      driver: "cloud",
      effect: "ReportOnly",
      active: [...DRIVERS],
      repos: DEFAULTS,
      cloud: DEFAULTS,
    },
  },
];

oracleProperty<Plan, null>({
  id: "medium",
  law: {
    statement:
      "For every mount table (OrbStack's share, DeviceFS, an SMB share, a USB stick, a read-only image, macFUSE, a simulator runtime, a second APFS volume, an unknown file system, each there or not) and every choice of the repositories' and the cloud's sections (any media, some unsupported, any mounts), every path has a medium (M1); what a driver scans is within what it supports, and a proposal is refused, saying where, exactly when its driver does not scan the path (a medium it did not choose and on no mount it named, or one it does not support) or its effect cannot act there (M2); no walk reads anything on a mount no active driver scans, and each one met is reported skipped once, saying no driver scans it (M3); a step stops when a path's medium or mount changed between planning and acting, and only then (M4); a walk run for one driver (the repositories' search, the residual's look at the newest change) reads nothing on a mount that driver does not scan, whatever another names (M5)",
    authority:
      "owner decision 2026-12-08 (media: Local, Network, VmShare, FileProvider, Virtual, System, Removable, Unknown; drivers declare theirs, effects what they need; walks only into active drivers' media; act-time re-check); owner decision 2026-12-08, later (what a driver scans is configurable per driver within what it supports: repos Local, Removable, Network, VmShare, by default Local; cloud FileProvider and Local, by default FileProvider; the others Local; `mounts` besides; adding a mount to one driver never makes another descend into it; no Trash on a share); owner report 2026-12-08 (~/OrbStack's NFS share timed out and failed the measurement)",
    limits:
      "Fixed mount shapes over one home; File Provider's folders by path (iCloud Drive's, CloudStorage's), Desktop and Documents' links are tests/host-errors.test.ts's and Places.ts's; time-outs and errors inside a walk are tests/host-errors.test.ts's (F1, F2); a medium's protection words are tests/engine-guards.test.ts's; only the repositories' and the cloud's sections choose (the others' choice is their defaults); M5 is shown on the search for repositories and the newest change, the walker (sizing) and the app inventory go where any driver scans; the engine's dropping of a claim outside its driver's scan is tests/engine-cloud.test.ts's; what config.json may name is tests/oracles/configMedia.oracle.test.ts's (CF7)",
  },
  owns: [
    "src/domain/medium.ts#mediumOf",
    "src/domain/medium.ts#mediumOfMount",
    "src/domain/medium.ts#effectRefusal",
    "src/engine/refusal.ts#refusal",
    "src/engine/mediumGuard.ts#withMedium",
    "src/system/Places.ts#placesOver",
    "src/domain/scan.ts#covers",
    "src/domain/scan.ts#scanRefusal",
    "src/domain/scan.ts#notScannedReason",
  ],
  histories: { arbitrary: historyArb, runs: 400, fixedSeeds: [1, 2], fixed: FIXED },
  model: () => null,
  driver: recording(drive),
  check: (history, observations) => thrownVerdict(observations) ?? check(history, observations),
});
