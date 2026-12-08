// config.json in one section per driver (owner decision 2026-12-05): the flat file of before is
// refused, pointing to the new shape; two entries naming one folder are refused, naming both; a
// revision the store recorded in the flat shape is rewritten into sections by its migration, so a
// run planned on it still reads its config.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { Result, Schema } from "effect";
import { describe, test } from "vitest";
import { loadConfig } from "../src/domain/config.ts";
import { ConfigFile } from "../src/domain/configFile.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { configFile } from "./support/world.ts";
import { HOME } from "./support/constants.ts";

const refusal = (raw: unknown) => {
  const loaded = loadConfig(raw, AbsolutePath.make(HOME));
  return Result.isFailure(loaded) ? loaded.failure : null;
};

const FLAT = {
  artifact_days: 30,
  archive_days: 90,
  worktree_days: 30,
  app_days: 90,
  docker_days: 14,
  downloads_installer_days: 3,
  scan_roots: ["~/Workspace"],
  archive_roots: ["~/Workspace"],
  archive_dir: "~/Archive/repos",
  keep_apps: ["com.figma.Desktop"],
  keep_repos: ["~/Workspace/precious"],
  delete_repos: { paths: ["~/Workspace/tutorials/**"], names: ["test-*"] },
  merged_prs: { delete_remote: false },
  sources: { caches: true },
};

describe("loading config.json", () => {
  test("the sectioned file loads", () => {
    assert.equal(refusal(configFile), null);
  });

  test("the flat file of before is refused, naming where each of its keys went", () => {
    assert.equal(
      refusal(FLAT),
      "config.json has the old flat shape; each driver has its own section now (README.md, Configuration): artifact_days → repos.artifact_days, archive_days → repos.archive_days, worktree_days → repos.worktree_days, app_days → apps.unused_days, docker_days → docker.unused_days, downloads_installer_days → downloads.installer_days, scan_roots → repos.roots, archive_roots → repos.archive_roots, archive_dir → repos.archive_dir, keep_apps → apps.keep, keep_repos → repos.keep, delete_repos → repos.delete, merged_prs → repos.delete_remote_branches",
    );
  });

  test("two entries of one list naming one folder are refused, naming both", () => {
    const repos = { ...configFile.repos, roots: ["~/Workspace", `${HOME}/Workspace/`] };
    assert.equal(
      refusal({ ...configFile, repos }),
      `repos.roots: "~/Workspace" and "${HOME}/Workspace/" name the same folder (${HOME}/Workspace)`,
    );
    const keep = { ...configFile.repos, keep: ["~/a/../b", "~/b"], archive_roots: ["/x/./", "/x"] };
    assert.equal(
      refusal({ ...configFile, repos: keep }),
      [
        `repos.archive_roots: "/x/./" and "/x" name the same folder (/x)`,
        `repos.keep: "~/a/../b" and "~/b" name the same folder (${HOME}/b)`,
      ].join("; "),
    );
  });

  test("one folder in two lists of a section is no duplicate: a root archived is in both", () => {
    const repos = { ...configFile.repos, roots: ["~/w"], archive_roots: ["~/w"], keep: ["~/w"] };
    assert.equal(refusal({ ...configFile, repos }), null);
  });

  test("two ownership keys naming one folder are refused, naming both", () => {
    assert.equal(
      refusal({ ...configFile, ownership: { "/a/../": "homebrew", "/": "cloud" } }),
      `ownership: "/a/../" and "/" name the same folder (/)`,
    );
  });

  test("a schema refusal says what is wrong", () => {
    assert.match(String(refusal({ ...configFile, docker: { unused_days: 0 } })), /unused_days/);
    assert.match(String(refusal({ apps: configFile.apps })), /repos/);
  });
});

// A database at the baseline holding `body` as a revision, migrated: the body as it is then.
const migratedBody = (body: unknown): Record<string, unknown> => {
  const db = new Database(":memory:");
  for (const file of ["0000_baseline.sql", "0001_driver_sections.sql", "0002_keep_lists.sql"]) {
    const sql = readFileSync(join(import.meta.dirname, "../drizzle", file), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) db.exec(statement);
    if (file === "0000_baseline.sql") {
      db.prepare("INSERT INTO config_revision (created_at, sha256, body) VALUES (1, ?, ?)").run(
        "0".repeat(64),
        JSON.stringify(body),
      );
    }
  }
  const row = db.prepare("SELECT body FROM config_revision").get() as { body: string };
  db.close();
  return JSON.parse(row.body) as Record<string, unknown>;
};

const byText = (a: string, b: string) => a.localeCompare(b);

// The same, as a run reads it.
const migrated = (body: unknown) => Schema.decodeUnknownSync(ConfigFile)(migratedBody(body));

describe("a revision recorded in the flat shape", () => {
  test("is rewritten into sections, each key where it went, a left-out one left out", () => {
    assert.deepEqual(migrated(FLAT), {
      repos: {
        roots: ["~/Workspace"],
        archive_roots: ["~/Workspace"],
        archive_dir: "~/Archive/repos",
        keep: ["~/Workspace/precious"],
        delete: { paths: ["~/Workspace/tutorials/**"], names: ["test-*"] },
        archive_days: 90,
        worktree_days: 30,
        artifact_days: 30,
        delete_remote_branches: false,
      },
      apps: { keep: ["com.figma.Desktop"], unused_days: 90 },
      docker: { unused_days: 14 },
      downloads: { installer_days: 3 },
      sources: { caches: true },
    });
  });

  test("one already in sections stays as it is", () => {
    assert.deepEqual(migrated(configFile), configFile);
  });
});

describe("a revision recorded with the global ignore of before", () => {
  test("has each entry in its driver's keep list, once; an owner no list holds is dropped", () => {
    const old = {
      ...configFile,
      ignore: {
        apps: ["com.tinyspeck.slackmacgap", configFile.apps.keep[0]],
        repos: ["~/Workspace/old"],
        owners: ["docker/desktop", "appFootprint/com.spotify.client", "repos//x/y", "homebrew/z"],
      },
    };
    const read = migrated(old);
    assert.deepEqual(
      [...read.apps.keep].toSorted(byText),
      [configFile.apps.keep[0] ?? "", "com.spotify.client", "com.tinyspeck.slackmacgap"].toSorted(
        byText,
      ),
    );
    assert.deepEqual(
      [...read.repos.keep].toSorted(byText),
      ["/x/y", "~/Workspace/old", ...configFile.repos.keep].toSorted(byText),
    );
    assert.deepEqual(read.docker, { keep: ["desktop"] });
    assert.ok(!("ignore" in migratedBody(old)));
  });

  test("without a Docker owner, no docker section is made", () => {
    const old = { ...configFile, ignore: { apps: ["com.tinyspeck.slackmacgap"] } };
    assert.equal(migrated(old).docker, undefined);
    assert.ok(!("ignore" in migratedBody(old)));
  });
});
