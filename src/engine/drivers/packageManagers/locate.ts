import { basename, dirname, join } from "node:path";
import { Option } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { Argv } from "../../host.ts";
import { pathOf } from "../../walker.ts";

export interface Locator {
  // The rule with the action, guards and default location.
  readonly rule: string;
  // A command printing the folder, or its parent when `suffix` is given.
  readonly ask?: Argv;
  // An environment variable naming the folder (or its parent).
  readonly env?: string;
  readonly suffix?: string;
}

export const locators: ReadonlyArray<Locator> = [
  { rule: "npm-cache", ask: ["npm", "config", "get", "cache"], suffix: "_cacache" },
  { rule: "pip-cache", ask: ["pip3", "cache", "dir"] },
  { rule: "uv-cache", ask: ["uv", "cache", "dir"] },
  { rule: "go-modcache", ask: ["go", "env", "GOMODCACHE"] },
  { rule: "go-build-cache", ask: ["go", "env", "GOCACHE"] },
  { rule: "cargo-registry-cache", env: "CARGO_HOME", suffix: "registry/cache" },
  { rule: "bun-cache", env: "BUN_INSTALL_CACHE_DIR" },
];

// The rules a locator stands for: the driver claims them by asking, not by glob.
export const locatedRules: ReadonlySet<string> = new Set([
  ...locators.map((locator) => locator.rule),
  "pnpm-store",
]);

// The folder a tool's answer names; null when it is not an absolute path.
export const locatedPath = (said: string, suffix?: string): AbsolutePath | null => {
  const line = said.trim().split("\n").at(-1)?.trim() ?? "";
  const path = suffix === undefined ? line : join(line, suffix);
  return Option.getOrNull(pathOf(path));
};

// A pnpm store version folder: "v3", "v10".
export const isStoreVersion = (name: string) => /^v\d+$/.test(name);

// pnpm prints the store version it uses (…/store/v10); the store root holds
// every version it ever made. Null when the answer names neither.
export const pnpmStore = (said: string) => {
  const current = locatedPath(said);
  if (current === null) return null;
  const versioned = isStoreVersion(basename(current));
  return { root: (versioned ? dirname(current) : current) as AbsolutePath, current };
};

// Where pnpm keeps stores: the one it names now, and its defaults on macOS
// (pnpm 10 and older in ~/Library/pnpm/store, newer in
// $XDG_DATA_HOME/pnpm/store), each once.
export const pnpmRoots = (
  home: string,
  named: AbsolutePath | null,
  xdgDataHome: string | undefined,
): ReadonlyArray<AbsolutePath> => {
  const xdg = xdgDataHome ?? join(home, ".local/share");
  const candidates = [named, join(xdg, "pnpm/store"), join(home, "Library/pnpm/store")];
  const paths = candidates.flatMap((one) => (one === null ? [] : Option.toArray(pathOf(one))));
  return [...new Set(paths)];
};
