// The program's own files, found the same way whether it runs from a checkout (src/*.ts) or from
// the installed package (the bundles in dist/, scripts/build.ts): from the folder of its
// package.json, never from a fixed depth below a source file.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Option, Schema } from "effect";

// npm's name for the package (the unscoped name was refused as too close to another, 2026-12-08);
// the product, its command and its config folder stay `oclean`.
const PACKAGE_NAME = "@goszczu/oclean";
const CONFIG_FOLDER = "oclean";

// The nearest folder at or above `start` that holds a package.json; null: none.
export const packageRootFrom = (start: string): string | null => {
  const up = dirname(start);
  if (existsSync(join(start, "package.json"))) return start;
  return up === start ? null : packageRootFrom(up);
};

// This program's package: the checkout, or the installed package.
export const packageRoot = packageRootFrom(import.meta.dirname) ?? import.meta.dirname;

const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String })),
);

const readText = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

// A package.json's name and version; null when it has none or cannot be read.
const manifestAt = (root: string) =>
  Option.getOrNull(decodeManifest(readText(join(root, "package.json"))));

// The one version the CLI and the plugin share (package.json).
export const ownVersion = manifestAt(packageRoot)?.version ?? "0.0.0";

// The version of the oclean package a file belongs to; null when it is in no
// oclean package (a stand-in, a wrapper script), which is not checked.
export const ocleanVersionOf = (file: string): string | null => {
  const root = packageRootFrom(dirname(file));
  const manifest = root === null ? null : manifestAt(root);
  return manifest?.name === PACKAGE_NAME ? manifest.version : null;
};

// Where the config is when none is given: config.json in the package's
// folder when there is one (a checkout), else the user's own,
// $XDG_CONFIG_HOME/oclean/config.json or ~/.config/oclean/config.json (an
// installed package, whose folder an update replaces).
export const defaultConfigPath = (
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
) => {
  const beside = join(root, "config.json");
  if (existsSync(beside)) return beside;
  const given = env["XDG_CONFIG_HOME"] ?? "";
  const configHome = given === "" ? join(home, ".config") : given;
  return join(configHome, CONFIG_FOLDER, "config.json");
};
