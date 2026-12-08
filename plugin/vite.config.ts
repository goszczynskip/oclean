import { isBuiltin } from "node:module";
import { gui } from "@opencode/plugin/gui/vite";
import { defineConfig, type Plugin } from "vite";

// The window has no Node: the gui() preset would leave a built-in external,
// and the bundle would fail when the app loads it. Whatever the GUI imports
// (its rpc.ts, the CLI's src/contract and the domain schemas behind it) must
// be pure, so a built-in fails the build instead, naming who imported it.
const noNode = (): Plugin => ({
  name: "mac-cleanup-no-node",
  enforce: "pre",
  resolveId(source, importer) {
    if (isBuiltin(source))
      this.error(`${importer ?? "?"} imports ${source}; the window has no Node`);
  },
});

export default defineConfig({ plugins: [noNode(), gui()] });
