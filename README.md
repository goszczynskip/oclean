# oclean

> [!WARNING]
> **Alpha: it changes a lot and may break.** Commands, the config file, the database and the panel change between
> releases, with no migration promised across `0.x` alpha versions. Review every step it proposes before you agree
> to it. **macOS only** (tested on recent macOS on Apple silicon).

A disk cleanup for macOS of what a developer's disk fills up with: idle git repositories (their build products,
dependencies, worktrees and merged branches, archived before they go), unused apps and what they leave in `~/Library`,
package managers' stores, toolchains, container engines, simulators, local AI models, Downloads. It is a command line
(`oclean`) and an [OpenCode](https://opencode.ai) Desktop plugin whose **Disk panel** shows what the disk holds and
cleans what you pick. One npm package holds both.

## Safety model

- **Nothing runs by itself.** A run starts when you start it (the panel's Clean, `/cleanup`, `oclean apply`) or
  from a daily schedule you turned on.
- **On its own, a run only does what loses nothing:** rebuildable folders of idle repositories (dependencies, build
  output), `git gc`, archiving an idle repository (with `zstd`) before its original is proposed for the Trash.
- **Everything else waits for your consent, step by step.** Removals go to the **macOS Trash** where they can.
- **Destructive steps** (what the Trash cannot bring back, or what reaches beyond this Mac, such as deleting a
  merged branch on the remote) need a separate, explicit confirmation of that step.
- **Never touched:** what you list in `repos.keep` / `apps.keep`, a worktree's uncommitted changes unless you agree
  to lose them, system and protected apps (protection lists ported from [Mole](https://github.com/tw93/Mole)), and
  the app the panel runs in (it is never asked to quit).
- To look without risk: `OCLEAN_READ_ONLY=1` refuses every command that changes something; `OCLEAN_HOME=<folder>`
  confines it to another home folder (its own Trash, tools and paths).

## Install

Requires macOS, [Node](https://nodejs.org) 24 or later, and `zstd` (`brew install zstd`). Optional, for their
drivers: the GitHub CLI `gh`, logged in (merged pull requests), a container engine, Xcode.

**OpenCode plugin (Disk panel):** add one line to your **global** `~/.config/opencode/opencode.json(c)` (OpenCode
Desktop loads GUI parts only from there), or run `opencode plugin add @goszczu/oclean`:

```jsonc
{
  "plugins": ["@goszczu/oclean"]
}
```

OpenCode installs the package, CLI included. The plugin runs the CLI with `node` from the OpenCode service's `PATH`;
if that is not Node 24 or later, name it:
`{ "package": "@goszczu/oclean", "options": { "node": "/absolute/path/to/node" } }`.
Open the **Disk** button in the status bar; with no config yet, the panel walks you through choosing folders.

**CLI only:**

```sh
npx @goszczu/oclean --help           # once, without installing
npm install -g @goszczu/oclean       # or install it: the command is `oclean`
oclean discover                     # folders in your home that hold repositories
oclean config --set "$(cat "$(npm root -g)/@goszczu/oclean/config.example.json")"   # a first config, then adjust it
oclean scan                         # what a run would do; changes nothing
```

The config lives in `~/.config/oclean/config.json` (`$XDG_CONFIG_HOME/oclean/` if set); the database, lock and icon
cache in `~/.local/state/mac-cleanup/`. The command's help still calls itself `cleanup`; use `oclean`.

**Uninstall:** remove `"@goszczu/oclean"` from `plugins` (or `opencode plugin remove @goszczu/oclean`),
`npm uninstall -g @goszczu/oclean`, and, to forget everything, delete `~/.config/oclean/` and
`~/.local/state/mac-cleanup/`. Archives it made stay where `repos.archive_dir` says.

## Versions

One version for the CLI and the plugin (they share a contract): [SemVer](https://semver.org) `0.x`, now alpha
(`0.1.0-alpha.N`). Pin one with `"@goszczu/oclean@0.1.0-alpha.2"`, or follow releases with
`"@goszczu/oclean@latest"`. A plugin told to use a CLI of another version (its `cli` option) refuses to start and
says so. Changes: [CHANGELOG.md](CHANGELOG.md).

## Development

```sh
git clone https://github.com/goszczynskip/oclean && cd oclean
pnpm install
pnpm check   # lint, format check, typecheck, tests (Vitest), plugin build
pnpm e2e     # the Disk panel in the real OpenCode Desktop, on a fixture (e2e/run.ts); not in CI
pnpm build   # dist/: the bundles npm pack ships (scripts/build.ts)
```

From a checkout, `bin/cleanup` runs the CLI from source (`ln -sf "$PWD/bin/cleanup" ~/.local/bin/cleanup`), reading
`config.json` in the checkout if there is one; load the plugin from the checkout with
`{ "package": "/path/to/oclean/plugin", "options": { "node": "/absolute/path/to/node" } }`. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Commands

`oclean <command> --help` lists a command's flags with what each does (the lists below say `cleanup`, the
command's name in a checkout).

<!-- gen:commands -->
- `cleanup scan [flags] [<path>]`: Show what apply would do now; changes nothing. Flags: `--project`, `--worktree`.
- `cleanup apply [flags] [<path>]`: Run the steps that need no consent and record the ones that do; with --continue, run the approved ones. Flags: `--project`, `--worktree`, `--session`, `--new-session`, `--continue`, `--approve`, `--decide`, `--revoke`, `--pause`, `--hold`, `--discard-changes`, `--confirm-destructive`, `--from-measure`, `--select`, `--selection`, `--confirm-all-destructive`, `--abort`.
- `cleanup keep [flags] [<path...>]`: Keep a repository (restoring it from its archive if needed) or, with --app, an app, for --for, --until or --forever. Flags: `--app`, `--label`, `--path`, `--origin`, `--for`, `--until`, `--forever`, `--release`.
- `cleanup report [flags]`: Show a run: its status, steps and unused apps. Flags: `--run`.
- `cleanup status [flags]`: Whether a cleanup runs now, and what the newest run waits for.
- `cleanup apps [flags]`: Every installed app with its size, last use and whether it is kept.
- `cleanup measure [flags]`: What the disk holds by category and project, and what a run would free. Flags: `--latest`, `--items`, `--volume`, `--progress`.
- `cleanup project [flags] <path>`: Show one project (a repository and its worktrees): its size, what a run would propose, what is kept.
- `cleanup config [flags]`: Print the config, or replace it with --set <json>. Flags: `--set`.
- `cleanup discover [flags]`: List the folders in your home directory that hold repositories, to pick scan roots and rules.
- `cleanup preflight [flags]`: What the chosen actions would ask before they act (an app open, a simulator booted); changes nothing. Flags: `--from-measure`, `--select`, `--selection`.
- `cleanup answer [flags]`: Answer a run's ask: resolve what is in the way, try again, skip, confirm or choose; the run goes on. Flags: `--run`, `--ask`, `--option`.
- `cleanup ignore [flags]`: List what each driver's keep list keeps (repos.keep, apps.keep, docker.keep), or change it with --add / --remove <driver>/<key>. Flags: `--add`, `--remove`.
- `cleanup app-icon [flags] <bundle...>`: The icons of app bundles the newest measurement knows, as PNG.
- `cleanup pr [flags] <path>`: A worktree whose pull request was merged: what cleaning it up would remove; --clean <fingerprint> does it. Flags: `--clean`.
- `cleanup debug [flags]`: What the local diagnostics say: recent errors with stack traces, a run's or measurement's span tree with timings, metric summaries. Flags: `--run`, `--measure`, `--trace`, `--errors`, `--metrics`, `--limit`.
- `cleanup empty-trash [flags]`: Empty from the Trash what one run put there, nothing else. Flags: `--run`, `--confirm`.

Every command: `--config` (The config file (default: config.json in a checkout, else ~/.config/oclean/config.json)), `--json` (Print the result as JSON).
<!-- /gen:commands -->

## Configuration

`config.json` has one section per driver (`repos`, `apps`, `docker`, …) beside the few keys every driver shares;
`config.example.json` shows it. The flat file of before 2026-12-05 is refused, the message naming where each of its
keys went. Two entries of one list (or two `ownership` keys) naming the same folder, such as `~/x` and
`/Users/me/x/`, are refused, the message naming both.

<!-- gen:config -->
Keys every driver shares:

| Key | | Means (default) |
|---|---|---|
| `session_dir` | optional | where run sessions live (the state folder) |
| `measure_max_age_hours` | optional | the oldest measurement the Disk panel's Clean may start from (24) |
| `ownership` | optional | for a path two drivers claim equally strongly, the driver that handles it: `{"~/Library/Caches/x": "homebrew"}` |
| `sources` | optional | the daily switches: a driver by its id, or a category key (Drivers, below) |
| `disk_strip` | optional | the Disk panel's line in OpenCode's bottom bar: free space and what a cleanup could reclaim (true) |

Each driver's own section (a key of an optional section is optional within it):

| Key | | Means (default) |
|---|---|---|
| `repos` | required | repositories: where to look, what to keep, trash and archive, and when |
| `repos.roots` | required | where to look for repositories |
| `repos.archive_roots` | required | only repositories under these are archived |
| `repos.archive_dir` | required | where archives go |
| `repos.keep` | required | repositories never archived or trashed (globs); the Disk panel's Ignore adds here |
| `repos.delete` | required | repositories trashed without an archive when idle: `paths` (globs, `**` crosses folders) or folder `names` |
| `repos.archive_days` | required | an idle repository is archived, and its original proposed for the Trash, after this |
| `repos.worktree_days` | required | an idle linked worktree is proposed for removal after this |
| `repos.artifact_days` | required | an idle repository's build products are removed after this |
| `repos.delete_remote_branches` | optional | delete a merged pull request's branch on the remote too (true) |
| `repos.artifact_rules` | optional | build-product rules besides the built-in ones (below) |
| `repos.artifact_rules_disabled` | optional | built-in build-product rules turned off, by name |
| `repos.media` | optional | where its driver scans instead of its defaults: media it supports (Drivers, below), such as `Local`, `Removable`, `Network`, `VmShare`, `FileProvider` |
| `repos.mounts` | optional | mount points (or folders) its driver may enter besides, when their medium is one it supports: `/Volumes/Work`, `~/OrbStack` |
| `apps` | required | installed apps |
| `apps.media` | optional | where its driver scans instead of its defaults: media it supports (Drivers, below), such as `Local`, `Removable`, `Network`, `VmShare`, `FileProvider` |
| `apps.mounts` | optional | mount points (or folders) its driver may enter besides, when their medium is one it supports: `/Volumes/Work`, `~/OrbStack` |
| `apps.keep` | required | apps never uninstalled, by bundle identifier (it survives moving or renaming them); the Disk panel's Ignore adds here |
| `apps.unused_days` | required | an app unused this long is proposed for uninstalling |
| `docker` | optional | Docker |
| `docker.media` | optional | where its driver scans instead of its defaults: media it supports (Drivers, below), such as `Local`, `Removable`, `Network`, `VmShare`, `FileProvider` |
| `docker.mounts` | optional | mount points (or folders) its driver may enter besides, when their medium is one it supports: `/Volumes/Work`, `~/OrbStack` |
| `docker.keep` | optional | Docker engines and VMs never deleted, by owner key; the Disk panel's Ignore adds here |
| `docker.unused_days` | optional | Docker images and build cache unused this long are pruned (30) |
| `xcode` | optional | Xcode |
| `xcode.media` | optional | where its driver scans instead of its defaults: media it supports (Drivers, below), such as `Local`, `Removable`, `Network`, `VmShare`, `FileProvider` |
| `xcode.mounts` | optional | mount points (or folders) its driver may enter besides, when their medium is one it supports: `/Volumes/Work`, `~/OrbStack` |
| `xcode.simulator_days` | optional | simulators unused this long are deleted (90) |
| `cloud` | optional | cloud folders |
| `cloud.media` | optional | where its driver scans instead of its defaults: media it supports (Drivers, below), such as `Local`, `Removable`, `Network`, `VmShare`, `FileProvider` |
| `cloud.mounts` | optional | mount points (or folders) its driver may enter besides, when their medium is one it supports: `/Volumes/Work`, `~/OrbStack` |
| `cloud.idle_days` | optional | cloud files untouched this long are offered to be kept in the cloud only (90) |
| `downloads` | optional | ~/Downloads |
| `downloads.media` | optional | where its driver scans instead of its defaults: media it supports (Drivers, below), such as `Local`, `Removable`, `Network`, `VmShare`, `FileProvider` |
| `downloads.mounts` | optional | mount points (or folders) its driver may enter besides, when their medium is one it supports: `/Volumes/Work`, `~/OrbStack` |
| `downloads.installer_days` | optional | installers in ~/Downloads already opened, untouched this long (7) |
| `downloads.idle_days` | optional | anything else in ~/Downloads untouched this long (30) |
<!-- /gen:config -->

### Drivers

<!-- gen:drivers -->
| Driver | Label | Shown in | Supports | Scans by default | Chosen in | `sources` switch | Without `sources` |
|---|---|---|---|---|---|---|---|
| `cloud` | Cloud folders | Cloud | `FileProvider`, `Local` | `FileProvider` | `cloud` | `cloud`, on without it | on |
| `docker` | Containers | Docker | `Local` | `Local` | `docker` | `docker` | off |
| `xcode` | Xcode | DevTools | `Local` | `Local` | `xcode` | `xcode`, else `devtools`; `DeleteSimulator`: `simulators` | off; `DeleteSimulator` off |
| `homebrew` | Homebrew | Homebrew | `Local` | `Local` | — | `homebrew`, else `caches` | off |
| `appleData` | macOS data | AppleData | `Local` | `Local` | — | `appleData`, else `caches` | off |
| `repos` | Repositories | Repos | `Local`, `Removable`, `Network`, `VmShare` | `Local` | `repos` | `repos`, on without it | on |
| `archives` | Repository archives | Repos | `Local` | `Local` | — | `archives`, on without it | on |
| `packageManagers` | Package managers | Packages | `Local` | `Local` | — | `packageManagers`, else `packages` | off |
| `runtimes` | Runtimes | Runtimes | `Local` | `Local` | — | `runtimes` | off |
| `models` | AI models | Models | `Local` | `Local` | — | `models` | off |
| `devToolData` | Developer tools' data | DevToolData | `Local` | `Local` | — | `devToolData`, else `caches` | off |
| `appFootprint` | Apps | Apps | `Local` | `Local` | `apps` | `appFootprint`, else `caches`; `Uninstall`: on without it | off; `Uninstall` on |
| `downloads` | Downloads | Downloads | `Local` | `Local` | `downloads` | `downloads`; off until it is on | off |
| `residual` | Unclaimed | Unknown | `Local` | `Local` | — | none: it only reports | — |

Supports: the media (where the bytes live) a driver's code can work on; it scans its defaults unless its section (Chosen in) says `media` (a list of media it supports, replacing the defaults, `[]` for none) or names `mounts` (mount points or folders it may enter besides, when their medium is one it supports). A medium it does not support is refused when config.json is loaded, naming the driver and what it supports; a mount on such a medium is not entered. A driver plans and acts only where it scans, each effect only where it can act (nothing is trashed, deleted or run by a tool on a `Network` or `VmShare` share: they have no Trash macOS keeps for certain); a Sealed cloud folder or an excluded mount stands wherever it is. No walk goes into a place no active driver scans (`Virtual`, `System` and `Unknown` never), and the measurement lists each such place as not scanned, with what to add to scan it.

For example, repositories on an external disk and in one OrbStack machine, and iCloud Drive with the legacy Dropbox folder and Google Drive's cache: `"repos": { …, "media": ["Local", "Removable"], "mounts": ["~/OrbStack"] }`, `"cloud": { "media": ["FileProvider", "Local"] }`.

Category keys, without `sources`: `caches` off, `packages` off, `devtools` off, `simulators` off, `docker` off, `runtimes` off, `models` off, `merged_prs` on. `merged_prs` gates the repos driver's merged pull requests.
<!-- /gen:drivers -->

### What runs is never removed

Whatever config.json says, nothing of the running cleanup is removed, nor any folder holding it: its own checkout
(`src/`, `plugin/`, `plugin/dist`, `node_modules`) or installed package (`dist/`, with `better-sqlite3` beside it in
a project's `node_modules`, a global prefix or OpenCode's plugin cache), the plugin's folder, the Node it runs on, its
state folder and config.json, and the app the plugin runs in. A repository holding the checkout gets no step at all (not even
`git gc`); its removal is withheld, with why. A step planned before is checked again right before it acts, through
symlinks too.

### Preparing apps

A step of an app (its caches, a reset, the app itself) asks first that the app be closed, as the app's
cleaning profile says: whether it must close for that kind of step, how it closes, and what closing it does.
Every app the chosen steps need closed is in one ask; they close together, each saying how it went. The app
the panel runs in is never asked: what needs it closed is left out, with why. Apps without a profile close by
their Quit menu, background helpers included.

<!-- gen:appProfiles -->
| App | Bundle ids | Needs it | Closes by | Closing also |
|---|---|---|---|---|
| Docker Desktop | `com.docker.docker`, `com.electron.dockerdesktop` | ClearCaches: closed, helpers may run; ClearOfflineCaches: closed, helpers may run; RemoveOldVersions: closed, helpers may run; ResetApp: closed, helpers too; Uninstall: closed, helpers too; other steps: closed, helpers too | `docker desktop stop` (its own), then Quit menu | Docker Desktop stops its engine: running containers stop |
| Tailscale | `io.tailscale.ipn.macsys`, `io.tailscale.ipn.macos` | ClearCaches: closed, helpers may run; ClearOfflineCaches: closed, helpers may run; RemoveOldVersions: closed, helpers may run; ResetApp: closed, helpers too; Uninstall: closed, helpers too; other steps: closed, helpers too | Quit menu | its network extension stays connected |
| Cloudflare WARP | `com.cloudflare.1dot1dot1dot1.macos` | ClearCaches: closed, helpers may run; ClearOfflineCaches: closed, helpers may run; RemoveOldVersions: closed, helpers may run; ResetApp: closed, helpers too; Uninstall: closed, helpers too; other steps: closed, helpers too | Quit menu | its daemon stays: WARP stays connected |
| Any app | any other | other steps: closed, helpers too | Quit menu |  |
<!-- /gen:appProfiles -->

## Diagnostics

Every command and the plugin's server part keep logs, spans and metrics on this Mac only, under the state folder's
`logs/` (`~/.local/state/mac-cleanup/logs/`, or `$OCLEAN_STATE/logs/`): one file per day for each of
`*.logs.jsonl` (failures with their whole cause and stack, and what the window reported), `*.traces.jsonl` (each
command, measure phase, driver call, step, guard and act, timed) and `*.metrics.jsonl` (step durations and outcomes,
bytes freed, guard stops by kind, CLI call latency, measure phases). Each line is an OTLP/JSON export request, so a
local OpenTelemetry Collector (`otlpjsonfile` receiver) or Jaeger can read them; nothing is ever sent anywhere, and no
network exporter exists in the program (`tests/telemetry-no-network.test.ts`). A call from the plugin and the
command it runs are one trace (`TRACEPARENT`). Files go after 14 days, or the oldest first past 200 MB.
`OCLEAN_DIAGNOSTICS=0` turns them off.

```sh
cleanup debug                # recent errors with stack traces, recent commands, metric summaries
cleanup debug --run r12      # the span trees of the traces that worked on run r12 (--measure 3, --trace <id>)
cleanup debug --errors --json
```

## License

GPL-3.0-only. Rules and checks ported from [Mole](https://github.com/tw93/Mole) are credited in [NOTICE](NOTICE) and in
the files they went to.
