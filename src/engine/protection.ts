// Laws: tests/oracles/protection.oracle.test.ts (PR1–PR5), tests/oracles/pathPattern.oracle.test.ts (G2, G5: /private)
// Checked on the path and on what it resolves to through symlinks.
// What runs (PR4, owner decision 2026-12-05 "never break itself", after run 1 trashed the
// installed plugin's plugin/dist as a build artifact): the running cleanup and the app it runs in
// (domain/running.ts) are never removed, nor anything inside them, nor a folder holding them,
// whatever config.json says. No exception for anything inside: a build folder, node_modules or a
// cache of its checkout is what it runs from; git gc in that checkout goes too (its target is the
// checkout).
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12: critical_roots and private_allowlist
// (lib/core/file_ops.sh:1044-1129, 1351-1364), ORPHAN_NEVER_DELETE_PATTERNS
// (lib/clean/apps.sh:820-830), ENDPOINT_SECURITY_BUNDLE_PREFIXES
// (lib/core/app_protection_data.sh:215-226). LATER(engine): port the rest of
// the protection data (DATA_PROTECTED_BUNDLES, should_protect_path).
import { selectsAnyForDeletion } from "../domain/pathPattern.ts";
import { isAtOrUnder } from "../domain/paths.ts";
import type { AbsolutePath } from "../domain/primitives.ts";
import type { RunningPart } from "../domain/running.ts";

// Where the owner's home is, and what runs: what protection needs to know of this machine.
export interface Sheltered {
  readonly home: AbsolutePath;
  readonly running: ReadonlyArray<RunningPart>;
}

// Never removed, nor anything below them.
const criticalTrees = [
  "/System",
  "/bin",
  "/sbin",
  "/etc",
  "/Library/Apple",
  "/Library/Extensions",
  "/Library/Keychains",
];

// Never removed themselves; what is inside may be (subject to the rest).
const criticalExact = new Set([
  "/",
  "/usr",
  "/Library",
  "/Applications",
  "/Users",
  "/Users/Shared",
  "/private",
]);

// Under /private, only these may be removed. A permission to delete, so read
// as a deleting rule: a hidden folder under them only where an entry spells
// its dot (none does).
const privateAllowed = [
  "/private/tmp/**",
  "/private/var/tmp/**",
  "/private/var/log/**",
  "/private/var/folders/**",
  "/private/var/db/diagnostics/**",
];

// Secrets and identity, by name anywhere in the path (case-insensitive).
const sensitiveNames = [
  "1password",
  "keychain",
  "bitwarden",
  "lastpass",
  "keepass",
  "dashlane",
  "enpass",
  "ssh",
  "gpg",
  "gnupg",
];

// Endpoint-security vendors: touching their caches trips tamper protection.
const endpointSecurity = ["com.crowdstrike.", "com.sentinelone.", "com.jamf.protect."];

const nameHit = (path: string) => {
  const lower = path.toLowerCase();
  return sensitiveNames.find((name) => lower.split("/").some((part) => part.includes(name)));
};

const RUNNING: Readonly<Record<RunningPart["of"], string>> = {
  cleanup: "the running cleanup",
  host: "the running OpenCode",
};

// A part of what runs at or above the path (the path is in it), or below it (removing the path
// removes it).
export const runningReason = (path: AbsolutePath, running: ReadonlyArray<RunningPart>) => {
  const inside = running.find((part) => isAtOrUnder(path, part.path));
  if (inside !== undefined) {
    const where = inside.path === path ? "" : ` (in ${inside.path})`;
    return `${path} is part of ${RUNNING[inside.of]}${where}`;
  }
  const holding = running.find((part) => isAtOrUnder(part.path, path));
  return holding === undefined ? null : `${path} holds ${RUNNING[holding.of]} (${holding.path})`;
};

// The reason is runningReason's: what it withholds is kept because it runs (engine/kept.ts).
export const isRunningReason = (reason: string) =>
  Object.values(RUNNING).some(
    (what) => reason.includes(` is part of ${what}`) || reason.includes(` holds ${what} (`),
  );

// Why `path` may never be removed; null when nothing protects it. The home
// folder itself is never removable.
export const protectionReason = (
  path: AbsolutePath,
  { home, running }: Sheltered,
): string | null => {
  if (path === home || criticalExact.has(path)) {
    return `${path} is a critical folder`;
  }
  const tree = criticalTrees.find((root) => isAtOrUnder(path, root));
  if (tree !== undefined) return `${path} is inside ${tree}`;
  if (isAtOrUnder(path, "/usr") && !isAtOrUnder(path, "/usr/local"))
    return `${path} is inside /usr`;
  if (isAtOrUnder(path, "/private") && !selectsAnyForDeletion(path, privateAllowed)) {
    return `${path} is inside /private`;
  }
  const secret = nameHit(path);
  if (secret !== undefined) return `${path} looks like it holds secrets (${secret})`;
  const security = endpointSecurity.find((prefix) => path.includes(`/${prefix}`));
  if (security !== undefined) return `${path} belongs to endpoint security (${security}*)`;
  return runningReason(path, running);
};
