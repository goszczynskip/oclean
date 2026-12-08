// Screenshots in e2e/artifacts/self/.
// Incident 2026-12-05: run 1 trashed the installed plugin's plugin/dist as a repository's build
// artifact, and after a restart OpenCode had no plugin. Here the app runs the cleanup from a copy
// of this checkout in the fixture's ~/Workspace (fixtures/install.ts), idle for long: its
// repository is offered nothing (the panel shows it locked in the Repos Kept group, with why: owner
// decision 2026-12-05), and a clean of every repository's build output leaves
// what it runs from (owner decision 2026-12-05 "never break itself").
import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test } from "vitest";
import { Schema } from "effect";
import { installCopy } from "../fixtures/install.ts";
import { cliCalls } from "../support/calls.ts";
import { cli, latestReport, pathsIn } from "../support/cli.ts";
import { keptGroup, lockTip, openKept } from "../support/kept.ts";
import { measure } from "../support/measuring.ts";
import { type Fixture, finish, startOnFixture } from "../support/scenario.ts";

const OWNER = "mac-cleanup";

// What `cleanup measure --items Repos --json` says of each repository, as far as read here.
const Items = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      actions: Schema.Array(Schema.Struct({ kind: Schema.String, effect: Schema.String })),
      stops: Schema.Array(
        Schema.Struct({ label: Schema.String, blocked: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
});

const touches = (path: string, root: string) =>
  path === root || path.startsWith(`${root}/`) || root.startsWith(`${path}/`);

describe("the cleanup never removes what it runs from", () => {
  let fixture: Fixture;

  beforeAll(async () => {
    fixture = await startOnFixture("self", [], { install: installCopy });
    await fixture.disk.open();
    await measure(fixture.disk);
  });

  afterAll(async () => {
    if (fixture === undefined) return;
    const errors = await finish(fixture);
    assert.deepEqual(errors, [], "the plugin wrote no errors to the console");
  });

  test("its repository is offered nothing, shown locked in Kept; the measurement says why", async () => {
    const { app, disk, world } = fixture;
    await disk.expand("Repos");
    const repos = (await disk.owners()).filter((one) => one.category === "Repos");
    assert.ok(repos.length > 0, "the other repositories are offered");
    assert.ok(
      !repos.some((one) => one.label === OWNER),
      `${OWNER} is not in the list: nothing in it may be cleaned (${repos.map((one) => one.label).join(", ")})`,
    );
    await openKept(app.page, "Repos");
    const kept = await keptGroup(app.page, "Repos");
    assert.ok(
      kept?.owners.some((one) => one.label === OWNER && one.lock && one.disabled),
      `${OWNER} is locked in Kept: ${JSON.stringify(kept)}`,
    );
    assert.match(await lockTip(app.page, OWNER), /is part of the running cleanup/);
    await app.page.screenshot("01-not-offered", await disk.panelRect());
    const said = await cli({ config: world.config, home: world.home }, [
      "measure",
      "--items",
      "Repos",
      "--json",
    ]);
    assert.equal(said.code, 0, said.stderr);
    const { items } = Schema.decodeUnknownSync(Schema.fromJsonString(Items))(said.stdout);
    const mine = items.find((one) => one.label === OWNER);
    assert.deepEqual(
      mine?.actions.map((one) => [one.kind, one.effect]),
      [["RemovalWithheld", "ReportOnly"]],
      `${OWNER} is only told about: ${JSON.stringify(mine)}`,
    );
    const blocked = mine?.stops.find((one) => one.label === "Remove repo")?.blocked ?? "";
    assert.match(blocked, /is part of the running cleanup$/, blocked);
  });

  test("cleaning every repository's build output leaves the plugin it runs from", async () => {
    const { app, disk, world } = fixture;
    const install = fixture.install;
    assert.ok(install !== null, "the cleanup is installed in the world");
    const blogDeps = join(world.home, "Workspace", "blog", "node_modules");
    assert.ok(existsSync(join(install.dist, "gui-experimental.cjs")), "the plugin is built there");
    assert.ok(existsSync(blogDeps), "the fixture is there");
    const mains = new Set((await cliCalls(app)).map((call) => call.main));
    assert.deepEqual([...mains], [join(install.root, "src", "main.ts")], "the CLI runs from it");

    await disk.chooseCategoryDepth("Repos", "Safe");
    await disk.settledFooter();
    await app.page.screenshot("02-chosen", await disk.panelRect());

    await app.page.click({ selector: "footer button", text: "Clean", exact: false });
    await app.page.waitFor(
      `document.querySelector('[aria-label="Categories"]') && [...document.querySelectorAll("footer button")].some((b) => b.innerText.trim() === "Close")`,
      "the run to finish",
      180_000,
    );
    await app.page.screenshot("03-done", await disk.panelRect());

    assert.ok(!existsSync(blogDeps), "another repository's dependencies went: the run acted");
    assert.ok(
      existsSync(join(install.dist, "gui-experimental.cjs")),
      "the plugin OpenCode loads stays",
    );
    assert.ok(
      lstatSync(join(install.root, "node_modules")).isSymbolicLink(),
      "its dependencies stay",
    );
    assert.ok(existsSync(join(install.root, "src", "main.ts")), "the CLI stays");
    const trashed = existsSync(world.trash) ? readdirSync(world.trash) : [];
    assert.ok(
      !trashed.includes(OWNER) && !trashed.includes("dist"),
      `trashed: ${trashed.join(", ")}`,
    );

    const report = await latestReport({ config: world.config, home: world.home });
    const onInstall = (spec: unknown) => pathsIn(spec).some((path) => touches(path, install.root));
    const touching = report.steps.filter((step) => onInstall(step.spec));
    assert.deepEqual(
      touching.filter((step) => step.state._tag === "Done").map((step) => step.ref),
      [],
      "no step acted on the install",
    );

    await app.page.click({ selector: "footer button", text: "Close", exact: false });
    await disk.settledFooter();
    await app.page.screenshot("04-closed", await disk.panelRect());
  });
});
