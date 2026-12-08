// The program's own files from a checkout and from an installed package: one version for the CLI
// and the plugin, a CLI of another version refused, and where the config is when none is given.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vitest";
import { Effect, Exit } from "effect";
import { cliOptions, versionRefusal } from "../plugin/src/cli.ts";
import {
  defaultConfigPath,
  ocleanVersionOf,
  ownVersion,
  packageRoot,
  packageRootFrom,
} from "../src/ownFiles.ts";

const scratches: Array<string> = [];
afterEach(() => {
  for (const dir of scratches.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// A package folder with a package.json and an entry file at dist/cli.js.
const packageWith = (manifest: object) => {
  const root = mkdtempSync(join(tmpdir(), "oclean-own-"));
  scratches.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify(manifest));
  mkdirSync(join(root, "dist"));
  writeFileSync(join(root, "dist", "cli.js"), "");
  return { root, cli: join(root, "dist", "cli.js") };
};

test("the version is the checkout's package.json version", () => {
  const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
  assert.equal(manifest.name, "@goszczu/oclean");
  assert.equal(ownVersion, manifest.version);
  assert.match(ownVersion, /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/);
});

test("the package root is the nearest folder with a package.json", () => {
  const { root, cli } = packageWith({ name: "@goszczu/oclean", version: "1.0.0" });
  assert.equal(packageRootFrom(join(cli, "..")), root);
  assert.equal(packageRootFrom("/"), null);
});

test("a CLI of the same version, or in no oclean package, is not refused", () => {
  const same = packageWith({ name: "@goszczu/oclean", version: ownVersion });
  const other = packageWith({ name: "something-else", version: "9.9.9" });
  // npm's `oclean` is not this package (it is published as @goszczu/oclean).
  const unscoped = packageWith({ name: "oclean", version: "9.9.9" });
  assert.equal(versionRefusal(same.cli), null);
  assert.equal(versionRefusal(other.cli), null);
  assert.equal(versionRefusal(unscoped.cli), null);
  assert.equal(versionRefusal("/nowhere/src/main.ts"), null);
  assert.equal(ocleanVersionOf(other.cli), null);
});

test("a CLI of another oclean version is refused, naming both versions", async () => {
  const older = packageWith({ name: "@goszczu/oclean", version: "0.0.1-alpha.0" });
  const refusal = versionRefusal(older.cli, "0.1.0-alpha.0");
  assert.match(refusal ?? "", /oclean 0\.0\.1-alpha\.0, this plugin is 0\.1\.0-alpha\.0/);
  if (ownVersion === "0.0.1-alpha.0") return;
  const exit = await Effect.runPromiseExit(cliOptions({ cli: older.cli }));
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit.cause), /they share one contract/);
});

test("the default config is a checkout's config.json, else the user's under XDG_CONFIG_HOME or ~/.config", () => {
  const { root } = packageWith({ name: "@goszczu/oclean", version: "1.0.0" });
  assert.equal(defaultConfigPath(root, {}, "/Users/me"), "/Users/me/.config/oclean/config.json");
  assert.equal(
    defaultConfigPath(root, { XDG_CONFIG_HOME: "/cfg" }, "/Users/me"),
    "/cfg/oclean/config.json",
  );
  writeFileSync(join(root, "config.json"), "{}");
  assert.equal(
    defaultConfigPath(root, { XDG_CONFIG_HOME: "/cfg" }, "/Users/me"),
    join(root, "config.json"),
  );
});
