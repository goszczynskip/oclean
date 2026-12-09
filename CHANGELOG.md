# Changelog

One version for the CLI and the OpenCode plugin. [SemVer](https://semver.org): `0.x` while alpha, and an alpha may
change the config, the database or the commands without a migration. Newest first. From 0.1.0-alpha.1 on, the
sections are written by [changesets](https://github.com/changesets/changesets) from `.changeset/*.md` (RELEASING.md).

## 0.1.0-alpha.3

### Patch Changes

- 1cedf93: Where each cleaner looks is now configurable in its own section of config.json. `media` replaces its
  default places (for example `"repos": { …, "media": ["Local", "Removable"] }` to find repositories on an
  external disk too), and `mounts` names mount points it may go into besides (`"mounts": ["/Volumes/Work",
  "~/OrbStack"]`). A cleaner can only be given what it supports. Repositories can be on this Mac's disk, an
  external disk, a network share or a VM's share (this Mac's disk by default). Cloud folders can be File
  Provider's folders or this Mac's disk (File Provider's by default: add `"Local"` to `cloud.media` for the
  legacy Dropbox folder's notice and Google Drive's cache). Every other cleaner works on this Mac's disk only.
  Asking for anything else stops at loading, naming the cleaner, the medium and what it supports.
  README's Drivers table lists what each one supports and scans by default.
  
  A mount one cleaner names is never walked by another. On a network or VM share nothing is trashed, deleted
  or run by a tool: such a cleaner only reports there. The measurement's skipped list now says what to add,
  for example `~/OrbStack is a VM share (OrbStack, nfs): no driver is set to scan it: add "VmShare" to
  repos.media or "~/OrbStack" to repos.mounts`. The settings show and edit each cleaner's media and mounts.

## 0.1.0-alpha.2

### Patch Changes

- 2732a26: Measuring and scanning no longer fail on a folder that doesn't answer, such as OrbStack's `~/OrbStack`
  share. oclean now knows where each folder's bytes live (this Mac's disk, a cloud folder, a network
  share, a VM's share, an external disk, the system volume) and only looks where one of its cleaners
  works. Network and VM shares, external disks, virtual file systems and file systems it doesn't know are
  not scanned. They show in the measurement's skipped list with the reason, for example
  "~/OrbStack is a VM share (OrbStack, nfs): no driver works there". A folder that doesn't answer within
  its time limit is listed too. A folder that can't be read is logged with its path and error code. Either
  way, the rest is still measured.
  A size that misses such a folder is marked as a lower bound. A cleanup step checks that its folders are
  still on the disk they were planned on (not unmounted or remounted since) and stops if they aren't. A
  `repos.roots` entry on a network share or external disk is skipped, and the skipped list says why.

## 0.1.0-alpha.1

### Patch Changes

- 6a3a024: **Closing apps before a cleanup.** The box over the Disk panel's bottom bar lists the apps to close (icon, name, a few words where closing matters: Docker's containers stop) with a status each and its own Close; the bottom bar is the one place for the primary action (Close N apps and clean, Clean without …, Try again, Pause/Stop, Close), and keeps its height in every state.

## 0.1.0-alpha.0

The first public alpha: one npm package, `@goszczu/oclean`, holding the CLI and the plugin.

- **Package.** `"plugins": ["@goszczu/oclean"]` in OpenCode's global config installs the plugin and its CLI; `npx @goszczu/oclean` or
  `npm install -g @goszczu/oclean` gives the `oclean` command. The package ships JavaScript bundles (`dist/`), the database
  migrations and the agent skill; it needs Node 24 or later. The config of an installed package lives in
  `~/.config/oclean/config.json`; a checkout keeps reading its own `config.json`.
- **Versioning.** The CLI and the plugin report one version; a plugin pointed at a CLI of another oclean version
  refuses to start, naming both.

What the alpha holds, from its history (2026-11-27 to 2026-12-05):

- **Engine.** Runs, steps and consent over a SQLite store (Effect v4, drizzle migrations); a session per run; a
  newer run supersedes an older one's waiting steps, so old approvals never act; Destructive steps need their own
  confirmation; removals go to the Trash where they can.
- **Drivers.** Repositories (idle repositories archived with zstd before their original is proposed for the Trash,
  stale worktrees, merged pull requests' branches, build products with evidence rules, extensible from the config),
  apps and their `~/Library` leftovers, Homebrew, package managers, toolchains and runtimes, containers and VMs,
  Xcode and simulators, local AI models, cloud folders (evicting to the cloud), Downloads, and an unclaimed
  residual. Cache knowledge and protection lists ported from Mole (see NOTICE).
- **Measuring.** What the disk holds by category, project and item, cached per folder, with an estimate of how long
  a measurement takes.
- **OpenCode plugin.** The Disk panel (measure, pick per category or item, clean, answer what is in the way), a
  settings page and setup, a review of a run's steps in its session, `/cleanup`, a daily schedule, and the agent
  skill that walks the owner through consent.
- **Preparing apps.** Apps a step needs closed are asked about together and closed through their profile; the app
  the panel runs in is never asked to quit.
