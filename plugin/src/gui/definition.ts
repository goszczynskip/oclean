// Read by the host before any setup runs.
// The window keeps no settings of its own: every one is in config.json (the bottom bar's disk line
// is `disk_strip`).
import { Plugin } from "@opencode/plugin/gui";
import { icons } from "./ui/icons.ts";

export const definition = Plugin.define({
  os: ["macos"],
  icons,
  i18n: {
    en: {
      title: "Mac cleanup",
      description:
        "What the daily run looks at and when it goes. The disk itself is in the Disk panel.",
      "command.settings": "Mac cleanup settings",
      "command.disk": "Mac cleanup: Disk",
      "command.measure": "Mac cleanup: Measure disk",
      "measure.started": "Measuring the disk",
      "measure.startedDetail":
        "Read-only: nothing is removed. The Disk panel shows where it is, and the numbers once done.",
      "disk.title": "Disk",
      "disk.description": "Disk usage and cleanup",
      "disk.openFailed": "The Disk panel did not open",
      "command.start": "Start Mac cleanup",
      "command.startFailed": "Mac cleanup did not start",
    },
  },
});

export type Definition = typeof definition;
