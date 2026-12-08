// No Node here: the plugin's window shortens paths with `tilde`.
import { Schema } from "effect";

// `path` is `root` itself or anywhere below it.
export const isAtOrUnder = (path: string, root: string) =>
  path === root || path.startsWith(`${root}/`);

// `path` is below `root`, never `root` itself.
export const isStrictlyUnder = (path: string, root: string) => path.startsWith(`${root}/`);

// The last segment of a normalised path (AbsolutePath): its file or folder name.
export const lastSegment = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// One of the two holds the other (or they are the same path).
export const overlaps = (a: string, b: string) => isAtOrUnder(a, b) || isAtOrUnder(b, a);

// `path` with the home folder written `~`: `/Users/me/x` → `~/x`. A path
// outside the home folder, even one sharing its prefix (`/Users/meother`),
// stays as it is.
export const tilde = (path: string, home: string) =>
  isAtOrUnder(path, home) ? `~${path.slice(home.length)}` : path;

// A path as the owner writes it in config.json: absolute or from `~/`.
export const isPathText = (text: string) => text.startsWith("/") || text.startsWith("~/");

export const PathText = Schema.String.check(
  Schema.makeFilter(isPathText, { expected: "an absolute path or one starting with ~/" }),
);
