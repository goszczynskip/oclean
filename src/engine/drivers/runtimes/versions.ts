import { isStrictlyUnder } from "../../../domain/paths.ts";
import type { AbsolutePath } from "../../../domain/primitives.ts";

// "v20.14.0" → [20, 14, 0]; non-numbers count as 0.
const numbersOf = (version: string) =>
  version
    .replace(/^v/, "")
    .split(".")
    .map((part) => Math.trunc(Number(part)) || 0);

// Newest first.
const byVersion = (a: string, b: string) => {
  const [left, right] = [numbersOf(a), numbersOf(b)];
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const order = (right[at] ?? 0) - (left[at] ?? 0);
    if (order !== 0) return order;
  }
  return a.localeCompare(b);
};

// The installed version an nvm alias names: "node" or "stable" the newest,
// "20" or "20.14" or "v20.14.0" the newest that starts so; null for an alias
// it cannot tell (lts/*, another alias), which keeps every version safe.
export const resolveNvmAlias = (alias: string, installed: ReadonlyArray<string>): string | null => {
  const sorted = installed.toSorted(byVersion);
  const wanted = alias.trim();
  if (wanted === "node" || wanted === "stable") return sorted[0] ?? null;
  const prefixed = wanted.startsWith("v") ? wanted : `v${wanted}`;
  if (!/^v\d+(\.\d+){0,2}$/.test(prefixed)) return null;
  return (
    sorted.find((version) => version === prefixed || version.startsWith(`${prefixed}.`)) ?? null
  );
};

// Whether an nvm alias can be told at all: an unknown one keeps everything.
export const aliasKnown = (alias: string | null, installed: ReadonlyArray<string>) =>
  alias === null || alias.trim() === "" || resolveNvmAlias(alias, installed) !== null;

// The version folder below `root` that a PATH entry (or a binary) lies in.
export const versionInside = (entry: string, root: AbsolutePath): string | null => {
  if (!isStrictlyUnder(entry, root)) return null;
  return entry.slice(root.length + 1).split("/")[0] ?? null;
};

// The first word of each line: `pyenv global` says one version per line.
export const firstWords = (output: string) =>
  output
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0] ?? "")
    .filter((word) => word !== "");

// `rustup toolchain list`: "stable-aarch64-apple-darwin (active, default)".
// The toolchains marked default, active or override.
export const rustupInUse = (output: string): ReadonlyArray<string> =>
  output.split("\n").flatMap((line) => {
    const [name] = line.trim().split(/\s+/);
    const marks = /\(([^)]*)\)/.exec(line)?.[1] ?? "";
    const used = marks
      .split(",")
      .some((mark) => ["default", "active", "override"].includes(mark.trim()));
    return name !== undefined && name !== "" && used ? [name] : [];
  });

// `.tool-versions`: "nodejs 20.11.1 18.19.0" per line; comments after #.
export const toolVersions = (text: string): ReadonlyMap<string, ReadonlyArray<string>> =>
  new Map(
    text.split("\n").flatMap((line) => {
      const [tool, ...versions] = (line.split("#")[0] ?? "").trim().split(/\s+/);
      return tool === undefined || tool === "" ? [] : [[tool, versions] as const];
    }),
  );
