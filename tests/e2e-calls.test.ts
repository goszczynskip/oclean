// The e2e scenarios assert "nothing runs" by the CLI calls the app really made (e2e/support/calls.ts):
// the Node the plugin is given records each call's arguments, a run is an `apply` that is not
// --pause or --abort, and arguments with spaces survive. A scenario's faults (e2e/support/faults.ts)
// make a call fail or wait, once or every time, and leave other calls alone.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, test } from "vitest";
import { callsFile, recordingNode, type App } from "../e2e/support/app.ts";
import { assertNoRun, cliCalls, runCalls } from "../e2e/support/calls.ts";
import { setFaults } from "../e2e/support/faults.ts";

const run = promisify(execFile);
let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "oclean-calls-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the CLI calls an e2e app made", () => {
  test("each call is recorded with its arguments, and only apply starts a run", async () => {
    const node = await recordingNode(root);
    const main = join(root, "main.mjs");
    await writeFile(main, "process.exit(0);\n");
    const app = { calls: callsFile(root) } as App;
    await run(node, [main, "measure", "--items", "Package managers"]);
    await run(node, [main, "apply", "--pause", "r1"]);
    await assertNoRun(app, "measuring and pausing start nothing");
    await run(node, [main, "apply", "--session", "s 1"]);
    assert.deepEqual(await cliCalls(app), [
      { main, command: "measure", args: ["--items", "Package managers"] },
      { main, command: "apply", args: ["--pause", "r1"] },
      { main, command: "apply", args: ["--session", "s 1"] },
    ]);
    assert.equal((await runCalls(app)).length, 1);
    await assert.rejects(assertNoRun(app, "a run was asked for"), /no run was started/);
  });
});

describe("the faults a scenario sets", () => {
  test("a once-only failure fails the first matching call only; a delay waits; others go on", async () => {
    const dir = join(root, "faults");
    await mkdir(dir, { recursive: true });
    const node = await recordingNode(dir);
    const main = join(root, "said.mjs");
    await writeFile(main, "process.stdout.write(process.argv.slice(2).join(' '));\n");
    await setFaults(dir, [
      { command: "measure --items", delaySeconds: 0, exitCode: 1, once: true },
      { command: "status", delaySeconds: 1, exitCode: 0, once: false },
    ]);
    await assert.rejects(run(node, [main, "measure", "--items", "Apps"]), (error: unknown) => {
      const { code, stderr } = error as { code: number; stderr: string };
      assert.equal(code, 1);
      assert.match(stderr, /^cleanup: injected failure \(measure --items\)/);
      return true;
    });
    assert.equal(
      (await run(node, [main, "measure", "--items", "Apps"])).stdout,
      "measure --items Apps",
    );
    const started = Date.now();
    assert.equal((await run(node, [main, "status"])).stdout, "status");
    assert.ok(Date.now() - started >= 1000, "the status call waited its delay");
    assert.equal((await run(node, [main, "measure", "--latest"])).stdout, "measure --latest");
    await setFaults(dir, []);
    assert.equal(
      (await run(node, [main, "measure", "--items", "Apps"])).stdout,
      "measure --items Apps",
    );
  });
});
