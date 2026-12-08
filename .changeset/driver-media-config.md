---
"@goszczu/oclean": patch
---

Where each cleaner looks is now configurable in its own section of config.json. `media` replaces its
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
