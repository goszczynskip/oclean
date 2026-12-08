// The real OpenCode Desktop (/Applications/OpenCode.app) with this checkout's plugin, isolated from
// the owner's app and data (support/app.ts, support/env.ts), on a fixture home (fixtures/build.ts).
// Not part of `pnpm check`: it needs macOS, the app, and about a minute per scenario; the window
// shows while it runs, leave it alone.
//   pnpm e2e                                   every scenario
//   pnpm e2e panel                             e2e/scenarios/panel.test.ts
//   pnpm e2e clean real-db                     two of them
//   pnpm e2e panel -- -t tooltip               Vitest flags after --
//   OCLEAN_E2E_KEEP=1 pnpm e2e panel           keep the fixture and the app's folders to look at
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { APP, CHECKOUT } from "./support/app.ts";

const SCENARIOS = join(CHECKOUT, "e2e", "scenarios");

const step = (command: string, args: ReadonlyArray<string>) => {
  const done = spawnSync(command, args, { cwd: CHECKOUT, stdio: "inherit" });
  if (done.status !== 0) process.exit(done.status ?? 1);
};

const scenarioFile = (name: string) => {
  const file = name.endsWith(".ts") ? name : join(SCENARIOS, `${name}.test.ts`);
  if (!existsSync(file)) {
    console.error(`no scenario ${name}; there are: ${readdirSync(SCENARIOS).join(", ")}`);
    process.exit(2);
  }
  return file;
};

const args = process.argv.slice(2);
const split = args.indexOf("--");
const names = split === -1 ? args : args.slice(0, split);
const flags = split === -1 ? [] : args.slice(split + 1);

if (process.platform !== "darwin" || !existsSync(APP)) {
  console.error(`pnpm e2e needs macOS and OpenCode Desktop at ${APP}`);
  process.exit(1);
}

const files =
  names.length === 0
    ? readdirSync(SCENARIOS)
        .filter((name) => name.endsWith(".test.ts"))
        .map((name) => join(SCENARIOS, name))
    : names.map((name) => scenarioFile(name));

step("pnpm", ["build:plugin"]);
step("pnpm", ["--dir", "e2e/driver", "build"]);
step("pnpm", [
  "exec",
  "vitest",
  "run",
  "--config",
  join(CHECKOUT, "e2e", "vitest.config.ts"),
  "--reporter=verbose",
  ...flags,
  ...files,
]);
