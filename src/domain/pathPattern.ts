// One glob over paths (or names), read in one of two ways, and nowhere else:
//
// - selectsForDeletion: as a shell reads it. `*`, `?` and `**` never take a
//   name that starts with a dot; a hidden name is selected only by a segment
//   of the pattern that spells the dot (`.cache/**`, `**/.next`, `.*`). A rule
//   that deletes takes no hidden folder its owner did not name.
// - protects: hidden names as any other (`~/work/**` keeps `~/work/.archive/x`
//   too). Whatever a pattern selects for deletion it also protects (law G3,
//   tests/oracles/pathPattern.oracle.test.ts); where keeping and deleting
//   words both name a path, the caller keeps it.
import { matchesGlob } from "node:path";

export const selectsForDeletion = (path: string, pattern: string): boolean =>
  matchesGlob(path, pattern);

// Hidden names as any other, as a shell's dotglob reads them: a hidden name
// is written behind HIDDEN, a character no name holds, so Node's shell rule
// never sees its dot, and each segment of the pattern may take HIDDEN first.
// `*`, `?` and `**` take a hidden name, and `.x` or `.*` still only one.
const HIDDEN = "\u{E000}";

const unhiddenPath = (path: string) =>
  path
    .split("/")
    .map((name) => (name.startsWith(".") ? `${HIDDEN}${name}` : name))
    .join("/");

// A segment that starts with an escaped dot (`\.x`, which Node reads as a
// hidden name's) is that dot as a class, which may follow HIDDEN.
const mayBeHidden = (segment: string) => {
  if (segment === "" || segment === "**") return segment;
  const written = segment.startsWith("\\.") ? `[.]${segment.slice(2)}` : segment;
  return `?(${HIDDEN})${written}`;
};

const unhiddenPattern = (pattern: string) =>
  pattern
    .split("/")
    .map((segment) => mayBeHidden(segment))
    .join("/");

export const protects = (path: string, pattern: string): boolean =>
  matchesGlob(unhiddenPath(path), unhiddenPattern(pattern));

export const protectsAny = (path: string, patterns: ReadonlyArray<string>): boolean =>
  patterns.some((pattern) => protects(path, pattern));

export const selectsAnyForDeletion = (path: string, patterns: ReadonlyArray<string>): boolean =>
  patterns.some((pattern) => selectsForDeletion(path, pattern));
