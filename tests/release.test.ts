// Releasing (RELEASING.md): one version, the package's, for the CLI and the plugin; changesets
// write it and the changelog, and an alpha is 0.1.0-alpha.N while changesets is in pre mode.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const manifest = (file: string) =>
  JSON.parse(read(file)) as { name: string; version?: string; private?: boolean };

test("the plugin's workspace package is private and has no version of its own", () => {
  // A version there could drift from the one the CLI and the plugin report (package.json's).
  const plugin = manifest("plugin/package.json");
  assert.equal(plugin.private, true);
  assert.equal(plugin.version, undefined);
});

test("in alpha pre mode the package's version is an alpha", () => {
  const pre = join(ROOT, ".changeset/pre.json");
  if (!existsSync(pre)) return;
  const { mode, tag } = JSON.parse(readFileSync(pre, "utf8")) as { mode: string; tag: string };
  if (mode !== "pre") return;
  assert.match(
    manifest("package.json").version ?? "",
    new RegExp(`^\\d+\\.\\d+\\.\\d+-${tag}\\.\\d+$`),
  );
});

test("every pending changeset releases the one package, oclean", () => {
  const changesets = readdirSync(join(ROOT, ".changeset")).filter(
    (file) => file.endsWith(".md") && file !== "README.md",
  );
  for (const file of changesets) {
    const front = /^---\n([\s\S]*?)\n---/.exec(read(`.changeset/${file}`))?.[1] ?? "";
    const names = [...front.matchAll(/^["']?([^"':]+)["']?\s*:/gm)].map((match) => match[1]);
    assert.deepEqual(names, ["oclean"], file);
  }
});

test("the changelog has the package's version", () => {
  assert.ok(read("CHANGELOG.md").includes(`\n## ${manifest("package.json").version}\n`));
});
