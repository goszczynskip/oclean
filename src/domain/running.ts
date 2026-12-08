// What the running cleanup is made of, and the app its panel runs in: never removed, nor anything
// inside it or holding it (engine/protection.ts). Derived at run time (system/Place.ts), never
// from config.json: no config can name it away.
import type { AbsolutePath } from "./primitives.ts";

export interface RunningPart {
  // A real path (symlinks resolved).
  readonly path: AbsolutePath;
  // "cleanup": its checkout (src/, plugin/, plugin/dist, node_modules), its plugin, the Node it
  // runs on, its state folder, its config.json; "host": the app the plugin runs in (OpenCode).
  readonly of: "cleanup" | "host";
}
