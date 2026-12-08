// The mount tables the medium laws are proved over (tests/oracles/medium.oracle.test.ts), as `mount`
// prints them on a Mac, the paths asked about and their medium in the owner's words, and the
// table production reads from them.
import { AbsolutePath } from "../../../src/domain/primitives.ts";
import { isAtOrUnder } from "../../../src/domain/paths.ts";
import { Effect } from "effect";
import type { Medium, MediumAt, MountTable } from "../../../src/domain/medium.ts";
import type { GuardProbesApi } from "../../../src/engine/guardEval.ts";

// Every medium, in the owner's words.
export const ALL_MEDIA: ReadonlyArray<Medium> = [
  "Local",
  "Network",
  "VmShare",
  "FileProvider",
  "Virtual",
  "System",
  "Removable",
  "Unknown",
];

// Guard probes that tell only where a path is now; asked anything else, the test dies.
export const mediumOnly = (now: (path: string) => MediumAt): GuardProbesApi => {
  const unasked = Effect.die("not asked");
  return {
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
    medium: (one) => Effect.succeed(now(one)),
  };
};

export const HOME = "/Users/h";
export const LIB = `${HOME}/Library`;

// Always there: the sealed system volume, its data volume (where firmlinks lead), devfs.
export const BASE = [
  "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
  "devfs on /dev (devfs, local, nobrowse)",
  "/dev/disk3s6 on /System/Volumes/VM (apfs, local, noexec, journaled, noatime, nobrowse)",
  "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)",
  "map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)",
];

// What may be mounted, as `mount` prints it, where, and its medium in the owner's words.
export const MOUNTS = {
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

export type MountKey = keyof typeof MOUNTS;
export const MOUNT_KEYS = Object.keys(MOUNTS) as Array<MountKey>;

// The paths asked about, each with its medium when no mount is over it (a plain folder there).
export const PATHS = [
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

export const mountText = (keys: ReadonlyArray<MountKey>) =>
  [...BASE, ...keys.map((key) => MOUNTS[key].line)].join("\n");

// The mount over a path, of those there.
export const mountOver = (keys: ReadonlyArray<MountKey>, path: string) =>
  keys.find((key) => isAtOrUnder(path, MOUNTS[key].at)) ?? null;

export const modelMedium = (keys: ReadonlyArray<MountKey>, path: string) => {
  const key = mountOver(keys, path);
  const plain = PATHS.find((one) => one.path === path)?.plain ?? "Local";
  // The system volume is sealed, read-only.
  return key === null
    ? { medium: plain as Medium, readOnly: plain === "System", at: null }
    : { medium: MOUNTS[key].medium as Medium, readOnly: MOUNTS[key].readOnly, at: MOUNTS[key].at };
};

// What production reads.

export const tableOf = async (keys: ReadonlyArray<MountKey>): Promise<MountTable> => {
  const { mountLineCandidates } = await import("../../../src/domain/mountLines.ts");
  const { localTable } = await import("../../../src/system/Places.ts");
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
export const folders = [
  ...new Set(
    [...PATHS.map((one) => one.path), ...MOUNT_KEYS.map((key) => MOUNTS[key].at)].flatMap((path) =>
      path
        .split("/")
        .slice(1)
        .map((_, index, parts) => `/${parts.slice(0, index + 1).join("/")}`),
    ),
  ),
];

export const ROOTS = [HOME, "/Volumes", "/Library/Developer"].map((one) => AbsolutePath.make(one));
