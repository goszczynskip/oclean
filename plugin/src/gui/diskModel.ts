import type { MeasureStatus, MeasureView, StepCategory } from "../rpc.ts";
import { ago, human } from "./words.ts";

// The measured categories. Each byte is in one: System is the rest of the
// volume, and Unclaimed what no driver knows yet.
export type SliceKey = StepCategory;

export interface Slice {
  readonly key: SliceKey;
  readonly bytes: number;
  readonly reclaimable: number;
  readonly status: MeasureStatus;
  // Why a category is partial or unavailable, as the CLI said it.
  readonly notes: ReadonlyArray<string>;
}

// The order the bar and the legend show, whatever order the CLI sent: what
// the owner works with first, then what is only reported, then the rest.
// Caches shows only in measurements from before the drivers.
export const SLICE_ORDER: ReadonlyArray<SliceKey> = [
  "Apps",
  "Repos",
  "Worktrees",
  "Artifacts",
  "DevTools",
  "Simulators",
  "Docker",
  "Runtimes",
  "Packages",
  "Homebrew",
  "DevToolData",
  "Models",
  "Archives",
  "Cloud",
  "Downloads",
  "AppleData",
  "Caches",
  "Unknown",
  "System",
];

// What the panel calls each slice.
export const LABELS: Record<SliceKey, string> = {
  Apps: "Apps",
  Repos: "Repos",
  Worktrees: "Worktrees",
  Artifacts: "Build artifacts",
  DevTools: "Developer tools & Xcode",
  Simulators: "Simulators",
  Docker: "Containers & VMs",
  Runtimes: "Runtimes",
  Packages: "Package managers",
  Homebrew: "Homebrew",
  DevToolData: "Developer tool data",
  Downloads: "Downloads",
  Models: "AI models",
  Archives: "Archives",
  Cloud: "Cloud folders",
  AppleData: "Apple data",
  Caches: "Caches (older measurement)",
  Unknown: "Unclaimed",
  System: "System",
};

export const EXPLAINED: Record<SliceKey, string> = {
  Apps:
    "Each app with everything it keeps: its bundle, caches, data, preferences and what an " +
    "uninstalled app left behind. Clearing caches is the default; uninstalling is deeper.",
  Repos:
    "Each repository as a tree: its worktrees (the main checkout too) with their branch and pull " +
    "request, their dependencies and build artifacts, and its branches here and on their remote. " +
    "Remove any layer; what removes something for good asks for your confirmation.",
  Worktrees: "Linked worktrees idle for a while, or whose pull request was merged.",
  Artifacts:
    "Rebuildable folders (node_modules, dist, target, .venv) of idle repositories, and " +
    "folders git ignores that are not known build folders (never ticked for you).",
  DevTools:
    "Xcode: DerivedData, archives, device support, simulators and their caches, toolchains.",
  Downloads:
    "Your Downloads folder: installers and archives already opened next to them (ticked), " +
    "and anything else left alone for a month (your own files, never ticked for you).",
  DevToolData:
    "What developer tools keep besides their caches: OpenCode's database and snapshots, AI " +
    "agents' old versions, editors' orphaned workspaces and old extensions, Pulumi, Terraform.",
  Homebrew:
    "Homebrew's downloads and old versions (brew cleanup, sized by its own dry run) and its " +
    "services' old logs.",
  Simulators: "Device simulators that are unavailable or long unused.",
  Docker:
    "Docker, Colima, OrbStack, Podman and other engines: images, containers, volumes, " +
    "build cache and the virtual disk. Pruning is the default; deleting a VM is deeper.",
  Runtimes:
    "Installed Node (nvm), Rust (rustup) and Python (pyenv, uv) versions; old ones are " +
    "uninstalled with their manager, never the one in use.",
  Packages:
    "Package stores and caches (pnpm, npm, uv, pip, Go, Cargo, …), cleaned with each tool's " +
    "own command where it has one.",
  Models: "Local AI models: Ollama's, LM Studio's and the Hugging Face cache.",
  Archives: "This program's own archives of idle repositories. Measured only.",
  Cloud:
    "Cloud folders (iCloud Drive, OneDrive, Dropbox, …): deleting there deletes in the " +
    "cloud, so nothing here is trashed; files may be evicted to download again on use.",
  AppleData:
    "Apple's own data in your home folder: Messages, Mail, Photos, Spotlight, logs and " +
    "temporary files. Mostly reported, with where to manage it.",
  Caches: "Caches as measured before the drivers; the drivers now count caches with their owners.",
  Unknown:
    "Folders no driver knows yet, in your home folder, /Applications, /opt/homebrew and your " +
    "own temporary folder, the biggest first. Never proposed for cleanup.",
  System:
    "Everything else on the volume: macOS, its own volumes (System, Preboot, VM, Recovery) " +
    "and what lies outside the folders looked at. Never reclaimable.",
};

// The categories the engine's drivers measure into, and what is left of the
// volume and of the home folder: shown in every measurement. The older ones
// (Worktrees, Build artifacts, Simulators, Archives, Caches) show only when a
// measurement has bytes in them; never as "not measured" rows.
export const ENGINE_SLICES: ReadonlySet<SliceKey> = new Set([
  "Apps",
  "Repos",
  "DevTools",
  "Docker",
  "Runtimes",
  "Packages",
  "Homebrew",
  "DevToolData",
  "Models",
  "Cloud",
  "Downloads",
  "AppleData",
  "Unknown",
  "System",
]);

const measured = (slice: Slice) =>
  ENGINE_SLICES.has(slice.key) || (slice.status !== "Unavailable" && slice.bytes > 0);

// The categories the measurement has, in the fixed order.
export const slices = (view: MeasureView): ReadonlyArray<Slice> => {
  const all = view.categories
    .map((entry) => ({
      key: entry.category,
      bytes: entry.bytes,
      reclaimable: entry.reclaimableBytes,
      status: entry.status,
      notes: entry.notes,
    }))
    .filter((slice) => measured(slice));
  return SLICE_ORDER.flatMap((key) => all.filter((slice) => slice.key === key));
};

// The volume's used share as Finder counts it, or null when it could not be
// read: used is the capacity less what is available.
export const usage = (view: MeasureView) => {
  if (view.volume === null || view.volume.totalBytes <= 0) return null;
  const { totalBytes, usedBytes, availableBytes, purgeableBytes } = view.volume;
  return {
    used: usedBytes,
    available: availableBytes,
    purgeable: purgeableBytes,
    total: totalBytes,
    fraction: usedBytes / totalBytes,
  };
};

// "432.6 GB used of 494.4 GB · 61.8 GB available (+ 8.5 GB the system can purge)".
export const volumeWords = (volume: NonNullable<ReturnType<typeof usage>>) => {
  const purgeable =
    volume.purgeable > 0 ? ` (+ ${human(volume.purgeable)} the system can purge)` : "";
  return {
    used: human(volume.used),
    rest: ` used of ${human(volume.total)} · ${human(volume.available)} available${purgeable}`,
  };
};

// A size as the Disk panel shows it: a partial measurement is a lower bound.
export const sizeOf = (bytes: number, status: MeasureStatus) => {
  if (status === "Unavailable") return "unavailable";
  return status === "Partial" ? `at least ${human(bytes)}` : human(bytes);
};

export const measuredAt = (takenAt: number, now: number) => {
  const minutes = Math.floor((now - takenAt) / 60);
  if (minutes < 1) return "Measured just now";
  if (minutes < 60) return `Measured ${minutes} min ago`;
  if (minutes < 24 * 60) return `Measured ${Math.floor(minutes / 60)} h ago`;
  return `Measured ${ago(takenAt, now)}`;
};
