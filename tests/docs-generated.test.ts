// README.md's generated sections (the commands, the config keys, the
// drivers) say what the code says now: a flag, a config key or a driver
// switch changed without `pnpm docs:gen` fails here. A section's markers
// missing is a failure too, never a section silently left out.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "vitest";
import { README, regenerated } from "../scripts/docs.ts";

describe("README.md's generated sections", () => {
  test("are what pnpm docs:gen writes from the code", async () => {
    const readme = await readFile(README, "utf8");
    const written = await regenerated(readme);
    assert.equal(readme, written, "README.md is stale: run pnpm docs:gen");
  });

  test("each one is written between its markers, whatever stood there", async () => {
    const stale = [
      "<!-- gen:commands -->\nSTALE-TEXT\n<!-- /gen:commands -->",
      "<!-- gen:config -->\n<!-- /gen:config -->",
      "<!-- gen:drivers -->\n| `docker` | x |\n<!-- /gen:drivers -->",
      "<!-- gen:appProfiles -->\n<!-- /gen:appProfiles -->",
    ].join("\n");
    const written = await regenerated(stale);
    assert.ok(!written.includes("STALE-TEXT") && !written.includes("| `docker` | x |"));
    assert.ok(written.includes("`--confirm-destructive`"));
    assert.ok(written.includes("| `measure_max_age_hours` | optional |"));
    assert.ok(written.includes("| `downloads` | Downloads |"));
    // Every app profile the manifest declares, and the default one.
    assert.ok(written.includes("| Docker Desktop | `com.docker.docker`"));
    assert.ok(written.includes("| Any app | any other |"));
  });

  test("a section without its markers fails", async () => {
    await assert.rejects(regenerated("<!-- gen:commands -->\n"), /has no <!-- gen:commands -->/);
  });
});
