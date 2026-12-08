// The published package as a user gets it: `npm pack` makes the tarball (its prepack builds
// dist/), npm installs it into a project's node_modules in the fixture's ~/Workspace, idle for long
// (fixtures/install.ts installPacked), and the app loads the plugin from there, which runs the CLI
// bundled beside it, not this checkout's source. The project's node_modules is what runs: a clean
// of every repository at Safe leaves it, the package's dist/ and better-sqlite3 beside it (owner
// decision 2026-12-05 "never break itself", for the packaged layout). Screenshots in
// e2e/artifacts/package/.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test } from "vitest";
import { installPacked } from "../fixtures/install.ts";
import { CHECKOUT } from "../support/app.ts";
import { cliCalls } from "../support/calls.ts";
import { latestReport, pathsIn } from "../support/cli.ts";
import { measure } from "../support/measuring.ts";
import { type Fixture, finish, startOnFixture } from "../support/scenario.ts";
import { waitForActingTraces } from "../support/traces.ts";
import { readSpans } from "../../src/system/telemetry/read.ts";

const touches = (path: string, root: string) =>
  path === root || path.startsWith(`${root}/`) || root.startsWith(`${path}/`);

describe("the packed package, installed in a project and loaded as a plugin", () => {
  let fixture: Fixture | undefined;

  beforeAll(async () => {
    fixture = await startOnFixture("package", [], { install: installPacked });
    await fixture.disk.open();
  });

  afterAll(async () => {
    if (fixture === undefined) return;
    const errors = await finish(fixture);
    assert.deepEqual(errors, [], "the plugin wrote no errors to the console");
  });

  test("the installed CLI answers --version with the package's version", () => {
    const install = fixture?.install ?? assert.fail("the package is installed");
    const said = execFileSync(process.execPath, [install.main, "--version"]).toString();
    const { version } = JSON.parse(readFileSync(join(CHECKOUT, "package.json"), "utf8"));
    assert.ok(said.includes(` v${String(version)}`), said);
  });

  test("the panel measures through the CLI in the installed package", async () => {
    const { app, disk } = fixture ?? assert.fail("the app started");
    const install = fixture?.install ?? assert.fail("the package is installed");
    await app.page.screenshot("01-opened");
    await measure(disk);
    await app.page.screenshot("02-measured");
    const mains = new Set((await cliCalls(app)).map((call) => call.main));
    assert.deepEqual([...mains], [install.main]);
  });

  test("cleaning every repository at Safe leaves the installed package and its dependency", async () => {
    const { app, disk, world } = fixture ?? assert.fail("the app started");
    const install = fixture?.install ?? assert.fail("the package is installed");
    const modules = join(install.root, "node_modules");
    const native = join(modules, "better-sqlite3");
    const blogDeps = join(world.home, "Workspace", "blog", "node_modules");
    assert.ok(existsSync(native) && existsSync(blogDeps), "the fixture is there");

    await disk.expand("Repos");
    await disk.chooseCategoryDepth("Repos", "Safe");
    await disk.settledFooter();
    await app.page.screenshot("03-chosen", await disk.panelRect());
    await app.page.click({ selector: "footer button", text: "Clean", exact: false });
    await app.page.waitFor(
      `document.querySelector('[aria-label="Categories"]') && [...document.querySelectorAll("footer button")].some((b) => b.innerText.trim() === "Close")`,
      "the run to finish",
      180_000,
    );
    await app.page.screenshot("04-done", await disk.panelRect());

    assert.ok(!existsSync(blogDeps), "another repository's dependencies went: the run acted");
    assert.ok(existsSync(join(install.dist, "gui-experimental.cjs")), "the plugin's bundle stays");
    assert.ok(existsSync(install.main), "the CLI stays");
    assert.ok(existsSync(native), "its native dependency stays");
    const report = await latestReport({ config: world.config, home: world.home });
    const onModules = (spec: unknown) => pathsIn(spec).some((path) => touches(path, modules));
    const acted = report.steps.filter((step) => step.state._tag === "Done" && onModules(step.spec));
    assert.deepEqual(
      acted.map((step) => step.ref),
      [],
      "no step acted on the node_modules that runs",
    );
  });

  test("the bundled plugin and CLI keep their diagnostics under the state folder, one trace per call", async () => {
    const { world } = fixture ?? assert.fail("the app started");
    const install = fixture?.install ?? assert.fail("the package is installed");
    const logs = join(world.state, "logs");
    const [trace] = await waitForActingTraces(logs);
    assert.ok(trace !== undefined, `a trace in ${logs} runs from "cli apply" to a step's act`);
    const call = trace.roots[0];
    assert.equal(call?.service, "mac-cleanup-plugin", "the call is the bundled server part's");
    const command = call.children[0];
    assert.equal(command?.name, "cleanup apply", "the bundled CLI's command is the call's child");
    assert.equal(command.service, "mac-cleanup-cli");
    const spans = readSpans(logs);
    const versions = new Set(spans.map(({ version }) => version));
    const { version } = JSON.parse(readFileSync(join(CHECKOUT, "package.json"), "utf8"));
    assert.deepEqual([...versions], [String(version)], "every span says the package's version");
    assert.ok(!existsSync(join(install.root, "logs")), "nothing is written in the project");
    assert.ok(!existsSync(join(install.dist, "logs")), "nor in the package");
  });
});
