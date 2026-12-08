---
name: mac-cleanup
description: "Set up or configure the daily Mac cleanup (which folders it scans, archives or trashes, which apps it proposes for the Trash) and walk the owner through a run's steps that wait for consent. Use when the owner asks to set up, change or review the cleanup, asks what it is doing, or when a cleanup report arrives in the session."
---

# Mac cleanup

`cleanup <command> --help` lists a command's flags. The plugin renders fenced blocks with the language
`mac-cleanup`: write each alone in your message part, with nothing else inside the fence. If a block shows as plain
JSON, the plugin is not loaded: ask the same questions in words and use the CLI.

## Runs

In a run's session the messages before yours are the run's report. Runs start from `/cleanup`, **Start Mac
cleanup** or the daily automation; run `cleanup apply --new-session` yourself only when the owner asks. The Disk
panel's **Clean** makes its own run of what the owner picked there: never start such a run, never pick for them.

**Never decide for the owner.** Record exactly what they said with `cleanup_decide`, and call `cleanup_continue`
only when they say to go on. Name runs by date and steps by path; refs (`r12`, `s5`) are for tools and commands.

A `DriverChore` runs at once and loses nothing; a `DriverAction` waits for the owner. Explain a step from its
description and `details`:

- `Destructive` (lost for good even through the Trash, or beyond this Mac): say what is lost and ask about that
  step. Only with their confirmation for it, decide it with `confirmDestructive`.
- `Default` and `Deeper` (clear an app's caches, or uninstall it): the owner chooses one, never both.
- `RemoveWorktree` with uncommitted changes: `discardChanges` only when the owner agreed to lose them.
- `DeleteRemoteBranch` deletes the branch on the remote, for everyone: say so, and decide it only on the owner's
  explicit word for that step.
- Something in the way (an app open) becomes an ask (`cleanup report --json`, `asks`); answer with
  `cleanup answer` only with the option the owner chose.
- A path two drivers claim equally ("needs your decision") is the owner's to give to one driver; never choose.

## A merged pull request

In a worktree's session, `cleanup_pr` without `confirm` returns the preview, its fingerprint and a block: show the
owner the block and ask. Only after they agree, call it again with `confirm` set to that fingerprint.

## Setup and settings

Without a config (`cleanup config --json` prints `"config": null`) the settings page offers a setup; show it with
the settings block. To set up in conversation instead: `cleanup discover --json` lists the home folder's folders
with how many repositories each holds; ask which hold code to clean, which of those to archive when idle and which
only to clean, which to trash without an archive (`repos.delete`) and which never to touch (`repos.keep`): the
file has one section per driver (`repos`, `apps`, …; README.md, Configuration). Say once
that rebuildable folders, `git gc` and archives happen on their own and that moving anything to the Trash always
waits for the owner. Write it with `cleanup config --set '<json>'`, then show `cleanup scan`; run `apply` only
when the owner asks.

Never run `cleanup measure` on your own: it walks the whole disk. Never edit `config.json` by hand: when the owner
asks in words, use `cleanup config --set` or `cleanup ignore --add <driver>/<key>`.

## Blocks

The settings, with a button to the settings page:

````
```mac-cleanup
{"view": "settings"}
```
````

A run's waiting steps with checkboxes, decision buttons and **Continue run** (`"run": null` for the newest):

````
```mac-cleanup
{"view": "run", "run": "r12"}
```
````

A merged pull request's preview with its **Clean** button, as `cleanup_pr` gives it:

````
```mac-cleanup
{"view": "pr", "session": "ses_…"}
```
````
