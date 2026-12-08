// Releasing (RELEASING.md): one version, the package's, for the CLI and the plugin; changesets
// write it and the changelog, and an alpha is 0.1.0-alpha.N while changesets is in pre mode;
// `pnpm release` publishes it and points npm's `latest` at it.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";
import { latestMove, npmIsRecent, onNpm, PUBLISH } from "../scripts/release.ts";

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

test("every pending changeset releases the one package, @goszczu/oclean", () => {
  const changesets = readdirSync(join(ROOT, ".changeset")).filter(
    (file) => file.endsWith(".md") && file !== "README.md",
  );
  for (const file of changesets) {
    const front = /^---\n([\s\S]*?)\n---/.exec(read(`.changeset/${file}`))?.[1] ?? "";
    const names = [...front.matchAll(/^["']?([^"':]+)["']?\s*:/gm)].map((match) => match[1]);
    assert.deepEqual(names, ["@goszczu/oclean"], file);
  }
});

// The first release (2026-12-08) failed before publishing: `changeset publish --tag latest` in pre
// mode ("Releasing under custom tag is not allowed in pre mode!"). `pnpm release` is
// scripts/release.ts: changeset publish with no tag, then `latest` moved to what it published.
describe("pnpm release", () => {
  const scripts = (
    JSON.parse(read("package.json")) as { scripts: Readonly<Record<string, string>> }
  ).scripts;

  test("publishes with changesets and never names a tag, which pre mode refuses", () => {
    assert.equal(scripts["release"], "node scripts/release.ts");
    assert.deepEqual(PUBLISH, ["exec", "changeset", "publish"]);
    // The publish job runs exactly `pnpm release`, with nothing added.
    assert.match(read(".github/workflows/release.yml"), /\n {10}script: pnpm release\n/);
    if (existsSync(join(ROOT, ".changeset/pre.json"))) {
      assert.doesNotMatch([scripts["release"] ?? "", ...PUBLISH].join(" "), /--tag\b/);
    }
  });

  test("latest moves to a version this run published, unless it is there already", () => {
    const given = { name: "@goszczu/oclean", version: "0.1.0-alpha.1" };
    assert.deepEqual(latestMove({ ...given, wasOnNpm: false, latest: null }), [
      "dist-tag",
      "add",
      "@goszczu/oclean@0.1.0-alpha.1",
      "latest",
    ]);
    assert.deepEqual(latestMove({ ...given, wasOnNpm: false, latest: "0.1.0-alpha.0" }), [
      "dist-tag",
      "add",
      "@goszczu/oclean@0.1.0-alpha.1",
      "latest",
    ]);
    assert.equal(latestMove({ ...given, wasOnNpm: false, latest: "0.1.0-alpha.1" }), null);
    // Published by an earlier run: this one moves nothing.
    assert.equal(latestMove({ ...given, wasOnNpm: true, latest: "0.1.0-alpha.0" }), null);
  });

  test("whether a version was on npm is read from npm view; an error other than E404 cannot tell", () => {
    const v = "0.1.0-alpha.1";
    assert.equal(onNpm(v, { status: 0, stdout: `"${v}"\n`, stderr: "" }), true);
    assert.equal(onNpm(v, { status: 0, stdout: "", stderr: "" }), false);
    const missing = '{"error":{"code":"E404","summary":"Not Found"}}';
    assert.equal(onNpm(v, { status: 1, stdout: missing, stderr: "npm error code E404" }), false);
    assert.equal(onNpm(v, { status: 1, stdout: "", stderr: "npm error code ETIMEDOUT" }), null);
  });

  test("an npm too old to move a dist-tag with OIDC is refused before anything is published", () => {
    assert.equal(npmIsRecent("11.21.3\n"), true);
    assert.equal(npmIsRecent("12.2.3"), true);
    assert.equal(npmIsRecent("11.19.1"), false);
    assert.equal(npmIsRecent("10.9.4"), false);
  });
});

test("the changelog has the package's version", () => {
  assert.ok(read("CHANGELOG.md").includes(`\n## ${manifest("package.json").version}\n`));
});
