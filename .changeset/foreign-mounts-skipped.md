---
"@goszczu/oclean": patch
---

Measuring and scanning no longer fail on a folder that doesn't answer, such as OrbStack's `~/OrbStack`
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
