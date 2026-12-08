// The plugin's place options (home, state, readOnly in opencode.json): decoded
// with Schema, passed to every CLI it starts as OCLEAN_* variables (a spawned
// call, a shell command of the schedule), and readOnly refusing what the
// plugin itself would change.
import assert from "node:assert/strict";
import { test } from "vitest";
import { Effect, Exit } from "effect";
import { cliEnv, cliOptions, envWords, stateDirOf, writable } from "../plugin/src/cli.ts";
import { commandOf } from "../plugin/src/server/schedule.ts";

const decoded = (options: Readonly<Record<string, unknown>>) =>
  Effect.runPromiseExit(cliOptions(options));

test("the place options reach the CLI as OCLEAN_* variables", async () => {
  const exit = await decoded({
    node: "/usr/bin/node",
    cli: "/cli/src/main.ts",
    home: "/fixture/home",
    readOnly: true,
  });
  assert.ok(Exit.isSuccess(exit));
  const options = exit.value;
  const env = cliEnv(options);
  assert.equal(env["OCLEAN_HOME"], "/fixture/home");
  assert.equal(env["OCLEAN_READ_ONLY"], "1");
  assert.equal(env["OCLEAN_STATE"], undefined);
  assert.equal(stateDirOf(options), "/fixture/home/.local/state/mac-cleanup");
  assert.deepEqual(envWords(options), ["env", "OCLEAN_HOME=/fixture/home", "OCLEAN_READ_ONLY=1"]);
  assert.equal(
    commandOf(options, "Measure"),
    "'env' 'OCLEAN_HOME=/fixture/home' 'OCLEAN_READ_ONLY=1' '/usr/bin/node' '/cli/src/main.ts' 'measure'",
  );
});

test("without place options the CLI runs as it always did", async () => {
  const exit = await decoded({ node: "/usr/bin/node", cli: "/cli/src/main.ts" });
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(envWords(exit.value), []);
  assert.ok(Exit.isSuccess(await Effect.runPromiseExit(writable(exit.value, "scheduling"))));
});

test("a malformed place option stops the plugin; readOnly refuses its own changes", async () => {
  for (const options of [{ home: "relative/home" }, { state: 3 }, { readOnly: "yes" }]) {
    assert.ok(Exit.isFailure(await decoded(options)), JSON.stringify(options));
  }
  const exit = await decoded({ readOnly: true });
  assert.ok(Exit.isSuccess(exit));
  const refused = await Effect.runPromiseExit(writable(exit.value, "scheduling"));
  assert.ok(Exit.isFailure(refused));
  assert.match(String(refused.cause), /read-only: scheduling refused/);
});
