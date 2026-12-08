// Where a path's bytes live (owner decision 2026-12-08): its medium, one axis of every path; who
// manages it (the claims and their owners, engine/ownership.ts) is the other. Decided here from the
// mount table alone, read once per run (system/Places.ts): no call into a mount is needed to know
// it, so a mount that does not answer (OrbStack's ~/OrbStack over NFS) cannot hang the decision.
// A driver declares the media it supports and those it scans by default (engine/drivers/manifest.ts);
// its config section may choose others it supports, and name mounts (`Scan`); an effect says what
// it needs of one (`EFFECT_MEDIA`); no walk goes into a place no active driver scans.
// When unsure, keep: a file system this does not know is Unknown, and Unknown is never scanned.
// Laws: tests/oracles/medium.oracle.test.ts (M1–M4)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { isAtOrUnder, isStrictlyUnder, tilde } from "./paths.ts";
import { AbsolutePath } from "./primitives.ts";

export const Medium = Schema.Literals([
  // This Mac's own disk (the data volume, or another local one mounted outside /Volumes).
  "Local",
  // A file server: nfs, smbfs, afpfs, webdav.
  "Network",
  // A virtual machine's files shared to the Mac (OrbStack's ~/OrbStack, Colima's, Lima's).
  "VmShare",
  // A cloud provider's folder through File Provider (iCloud Drive, Dropbox, OneDrive, Google
  // Drive): local bytes on this disk, the rest in the cloud.
  "FileProvider",
  // Made up by software, not stored on a disk: devfs, CoreDevice's DeviceFS (FSKit), autofs,
  // macFUSE/osxfuse, tmpfs.
  "Virtual",
  // The sealed, read-only system volume and the system's own volumes.
  "System",
  // An external disk (mounted under /Volumes, /media, /run/media).
  "Removable",
  // A file system this does not know: never scanned.
  "Unknown",
]);
export type Medium = typeof Medium.Type;

export const MEDIA: ReadonlyArray<Medium> = Medium.literals;

// One line of the mount table.
export interface MountEntry {
  readonly device: string;
  readonly path: AbsolutePath;
  readonly fsType: string;
  // The mount's options as `mount` prints them: local, read-only, sealed, nobrowse, fskit…
  readonly flags: ReadonlyArray<string>;
}

// What the medium of a path is decided from: the mount table and how this Mac's paths lead into it.
export interface MountTable {
  // None when the table could not be read: every path is Unknown then.
  readonly mounts: ReadonlyArray<MountEntry>;
  // The sealed system volume's firmlinks into the data volume (/usr/share/firmlinks: /Users,
  // /Applications, /private, /opt…).
  readonly firmlinks: ReadonlyArray<AbsolutePath>;
  // The root's symbolic links (/var → /private/var, /tmp → /private/tmp).
  readonly aliases: ReadonlyMap<AbsolutePath, AbsolutePath>;
  // Folders File Provider keeps (iCloud Drive's, ~/Library/CloudStorage's, Desktop and Documents
  // when iCloud keeps them); `under` ones hold a provider per folder inside.
  readonly fileProviders: ReadonlyArray<{ readonly path: AbsolutePath; readonly label: string }>;
  readonly fileProviderParents: ReadonlyArray<AbsolutePath>;
}

// A path's medium, the mount it is on and why.
export const MediumAt = Schema.Struct({
  medium: Medium,
  // The mount point (the data volume's for a firmlinked path); null when none is known.
  mount: Schema.NullOr(AbsolutePath),
  // The folder that has this medium: the mount point, or the folder File Provider keeps.
  place: Schema.NullOr(AbsolutePath),
  fsType: Schema.NullOr(Schema.String),
  // Who made it, where known: OrbStack, iCloud Drive.
  label: Schema.NullOr(Schema.String),
  readOnly: Schema.Boolean,
});
export type MediumAt = typeof MediumAt.Type;

export type MediumOf = (path: string) => MediumAt;

const NETWORK = new Set([
  "nfs",
  "nfs4",
  "smbfs",
  "afpfs",
  "webdav",
  "cifs",
  "smb3",
  "ftp",
  "ncpfs",
]);
// Shared into a VM's guest or out of it: only a VM makes these.
const VM_ONLY = new Set(["virtiofs", "9p", "vboxsf", "prl_fs", "vmhgfs"]);
const VIRTUAL = new Set([
  "devfs",
  "devicefs",
  "autofs",
  "macfuse",
  "osxfuse",
  "osxfusefs",
  "fusefs",
  "fuse",
  "nullfs",
  "bindfs",
  "fdesc",
  "kernfs",
  "procfs",
  "mtmfs",
  "tmpfs",
  "ramfs",
  "proc",
  "sysfs",
  "devtmpfs",
  "devpts",
  "cgroup",
  "cgroup2",
  "securityfs",
  "debugfs",
  "tracefs",
  "pstore",
  "bpf",
  "mqueue",
  "hugetlbfs",
  "configfs",
  "fusectl",
  "binfmt_misc",
  "efivarfs",
  "rpc_pipefs",
  "nsfs",
]);
const DISK = new Set([
  "apfs",
  "hfs",
  "exfat",
  "msdos",
  "ntfs",
  "ufs",
  "lifs",
  "udf",
  "cd9660",
  "ext2",
  "ext3",
  "ext4",
  "xfs",
  "btrfs",
  "zfs",
  "f2fs",
  "vfat",
  "jfs",
  "reiserfs",
  "overlay",
]);
const READ_ONLY_IMAGES = new Set(["squashfs", "iso9660", "erofs"]);
const REMOVABLE_PARENTS = ["/Volumes", "/media", "/run/media", "/mnt"];
const SYSTEM_VOLUMES = "/System/Volumes";
const DATA_VOLUME = AbsolutePath.make("/System/Volumes/Data");

// Who made a VM share, from its device or where it is mounted.
const VM_MAKERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/orbstack/iu, "OrbStack"],
  [/colima/iu, "Colima"],
  [/lima/iu, "Lima"],
  [/rancher/iu, "Rancher Desktop"],
  [/podman/iu, "Podman"],
  [/docker/iu, "Docker"],
  [/utm/iu, "UTM"],
];

const vmMaker = (mount: MountEntry) =>
  VM_MAKERS.find(([pattern]) => pattern.test(mount.device) || pattern.test(mount.path))?.[1] ??
  null;

const isReadOnly = (mount: MountEntry) =>
  mount.flags.includes("read-only") || mount.flags.includes("ro") || mount.flags.includes("rdonly");

const fsTypeOf = (mount: MountEntry) => mount.fsType.toLowerCase();

const isNetwork = (fs: string) => NETWORK.has(fs) || fs === "fuse.sshfs";

const isVirtual = (fs: string) =>
  VIRTUAL.has(fs) || fs.startsWith("fuse.") || fs.startsWith("osxfuse");

// The sealed system volume, a simulator runtime's, a read-only image's, the system's own volumes.
const isSystemVolume = (mount: MountEntry, fs: string) =>
  mount.flags.includes("sealed") ||
  READ_ONLY_IMAGES.has(fs) ||
  (mount.path === "/" && isReadOnly(mount)) ||
  (isStrictlyUnder(mount.path, SYSTEM_VOLUMES) && mount.path !== DATA_VOLUME);

const isRemovable = (mount: MountEntry) =>
  REMOVABLE_PARENTS.some((parent) => isStrictlyUnder(mount.path, parent));

// A file server's share, or a VM's (OrbStack's NFS share is a VM's); null for anything else.
const shared = (mount: MountEntry, fs: string) => {
  if (!isNetwork(fs) && !VM_ONLY.has(fs)) return null;
  const maker = vmMaker(mount);
  if (maker !== null) return { medium: "VmShare" as const, label: maker };
  return { medium: VM_ONLY.has(fs) ? ("VmShare" as const) : ("Network" as const), label: null };
};

// What a disk's (or something else's) mount is; an FSKit file system that is not a disk's
// (DeviceFS) is made up.
const onDisk = (mount: MountEntry, fs: string): Medium => {
  if (isVirtual(fs)) return "Virtual";
  if (isSystemVolume(mount, fs)) return "System";
  if (DISK.has(fs)) return isRemovable(mount) ? "Removable" : "Local";
  return mount.flags.includes("fskit") ? "Virtual" : "Unknown";
};

// The medium of what is mounted, by its file system, options and place.
export const mediumOfMount = (mount: MountEntry): { medium: Medium; label: string | null } => {
  const fs = fsTypeOf(mount);
  return shared(mount, fs) ?? { medium: onDisk(mount, fs), label: null };
};

// The path with the root's links followed (/var/folders → /private/var/folders).
const unaliased = (table: MountTable, path: string) => {
  for (const [link, target] of table.aliases) {
    if (isAtOrUnder(path, link)) return `${target}${path.slice(link.length)}`;
  }
  return path;
};

// Where the data volume holds the path, when the sealed system volume leads there by a firmlink.
const throughFirmlink = (table: MountTable, path: string) =>
  table.firmlinks.some((link) => isAtOrUnder(path, link)) ? `${DATA_VOLUME}${path}` : null;

// At or under a mount point; everything is under the root's.
const onMount = (path: string, mount: string) => mount === "/" || isAtOrUnder(path, mount);

const deepestAt = (table: MountTable, path: string) =>
  table.mounts
    .filter((mount) => onMount(path, mount.path))
    .reduce<MountEntry | null>(
      (deepest, mount) =>
        deepest === null || mount.path.length > deepest.path.length ? mount : deepest,
      null,
    );

// The mount a path is on: the deepest over it as written (~/OrbStack, /Volumes/share); when that is
// the root's and a firmlink leads the path to the data volume, the deepest over it there.
const mountOf = (table: MountTable, path: string) => {
  const own = deepestAt(table, path);
  const data = throughFirmlink(table, path);
  return own !== null && own.path === "/" && data !== null ? deepestAt(table, data) : own;
};

const fileProviderOf = (table: MountTable, path: string) => {
  const kept = table.fileProviders.find((one) => isAtOrUnder(path, one.path));
  if (kept !== undefined) return kept;
  const parent = table.fileProviderParents.find((one) => isStrictlyUnder(path, one));
  const name = parent === undefined ? undefined : path.slice(parent.length + 1).split("/")[0];
  return parent === undefined || name === undefined
    ? null
    : { path: AbsolutePath.make(`${parent}/${name}`), label: name };
};

const unknownAt: MediumAt = {
  medium: "Unknown",
  mount: null,
  place: null,
  fsType: null,
  label: null,
  readOnly: false,
};

// Law M1: every path has a medium. The deepest mount at or above it (a firmlinked path's on the
// data volume too) decides; a Local folder File Provider keeps is FileProvider.
export const mediumOf = (table: MountTable, path: string): MediumAt => {
  const plain = unaliased(table, path);
  const mount = mountOf(table, plain);
  if (mount === null) return unknownAt;
  const { medium, label } = mediumOfMount(mount);
  const at: MediumAt = {
    medium,
    mount: mount.path,
    place: mount.path,
    fsType: mount.fsType,
    label,
    readOnly: isReadOnly(mount),
  };
  if (medium !== "Local") return at;
  const provider = fileProviderOf(table, plain);
  return provider === null
    ? at
    : { ...at, medium: "FileProvider", place: provider.path, label: provider.label };
};

// The mount points strictly inside `root` on another mount than root's: what a walk that must stay
// on root's file system (du -x) has to go around.
export const mountsInside = (table: MountTable, root: string): ReadonlyArray<MountEntry> => {
  const own = mediumOf(table, root).mount;
  return table.mounts.filter((mount) => isStrictlyUnder(mount.path, root) && mount.path !== own);
};

const MEDIUM_WORDS: Readonly<Record<Medium, string>> = {
  Local: "this Mac's disk",
  Network: "a network mount",
  VmShare: "a VM share",
  FileProvider: "a cloud folder (File Provider)",
  Virtual: "a virtual file system",
  System: "a system volume",
  Removable: "an external disk",
  Unknown: "an unknown file system",
};

export const mediumWords = (medium: Medium) => MEDIUM_WORDS[medium];

// "a VM share (OrbStack, nfs)".
export const describeMedium = (at: MediumAt) => {
  const detail = [at.label, at.fsType].filter((one) => one !== null && one !== "");
  return detail.length === 0
    ? mediumWords(at.medium)
    : `${mediumWords(at.medium)} (${detail.join(", ")})`;
};

// A place no walk went into or that could not be read, and why: `reason` follows the path ("~/OrbStack
// is a VM share (OrbStack, nfs): no driver works there"), shown with the measurement's skipped
// places.
export const SkippedPlace = Schema.Struct({ path: AbsolutePath, reason: Schema.String });
export type SkippedPlace = typeof SkippedPlace.Type;

export const placeLine = (place: SkippedPlace, home: string) =>
  `${tilde(place.path, home)} ${place.reason}`;

// What each effect needs of the medium of every path it touches: the Trash one on the same volume
// (this disk's or an external one's .Trashes), a deletion a writable disk, an eviction File
// Provider, a tool's own command the disk its data is on. A report runs nothing. A file server's or
// a VM's share has no Trash macOS keeps for certain (Finder deletes there at once, unless the
// server keeps a .Trashes of its own): nothing that removes acts there, nor a tool's command; a
// driver set to scan one only reports (owner decision 2026-12-08: when unsure, refuse).
export type EffectKind = "Trash" | "Delete" | "Evict" | "ToolCommand" | "ReportOnly";

export const EFFECT_MEDIA: Readonly<Record<EffectKind, ReadonlyArray<Medium>>> = {
  Trash: ["Local", "Removable"],
  Delete: ["Local", "Removable"],
  Evict: ["FileProvider"],
  ToolCommand: ["Local", "Removable"],
  ReportOnly: MEDIA,
};

// Why the effect may not touch a path on this medium; null when it may.
export const effectRefusal = (effect: EffectKind, path: string, at: MediumAt, home: string) => {
  if (!EFFECT_MEDIA[effect].includes(at.medium)) {
    return `${tilde(path, home)} is on ${describeMedium(at)}: ${effect === "Evict" ? "only a cloud folder's files are evicted" : `no ${effect === "ToolCommand" ? "tool command" : effect === "Delete" ? "deletion" : "move to the Trash"} acts there`}`;
  }
  const writes = effect === "Trash" || effect === "Delete" || effect === "Evict";
  return writes && at.readOnly ? `${tilde(path, home)} is on a read-only disk` : null;
};

// How long one call into a folder may take on each medium before it counts as not answering; a
// medium no walk goes into is never called.
export const CALL_LIMIT_MS: Readonly<Record<Medium, number>> = {
  Local: 10_000,
  FileProvider: 10_000,
  // An external disk may first have to spin up.
  Removable: 30_000,
  // A file server's or a VM's share is walked only where a driver is set to scan it: a share that
  // does not answer is given up within this.
  Network: 15_000,
  VmShare: 10_000,
  Virtual: 0,
  System: 10_000,
  Unknown: 0,
};
