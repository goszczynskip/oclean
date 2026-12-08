// OPENCODE_DESKTOP_TEST_ROOT=<root>/app makes the app keep everything under it (user data, XDG
// folders, its single-instance lock), so it runs beside the owner's app; its background service
// gets a free port of its own (service.json). Teardown ends anything whose command line names the
// root, and removes the root.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { APP_SWITCHES, cleanEnv } from "./env.ts";
import { type Fault, faultScript, setFaults } from "./faults.ts";
import { Page } from "./page.ts";
import { freePort, processesUnder, stopProcess } from "./processes.ts";

const run = promisify(execFile);

export const APP = "/Applications/OpenCode.app/Contents/MacOS/OpenCode";
export const CHECKOUT = resolve(import.meta.dirname, "../..");
export const ARTIFACTS = join(CHECKOUT, "e2e", "artifacts");
const ROOT_PREFIX = "oclean-e2e-";

// The window's page size every scenario runs at.
export const WINDOW = { width: 1600, height: 1000 };

// Where the CLI works, as the plugin's options say (plugin/src/cli.ts).
export interface PluginPlace {
  readonly config: string;
  readonly home?: string;
  readonly state?: string;
  readonly readOnly?: boolean;
}

export interface App {
  readonly root: string;
  readonly page: Page;
  // Where the app keeps its folders, and the CLI wrapper its faults (faults.ts).
  readonly appRoot: string;
  // Where the plugin's every CLI call is recorded (calls.ts).
  readonly calls: string;
  readonly stop: () => Promise<void>;
}

// A unique root under the system's temporary folder, by its real path (the
// CLI compares real paths).
export const makeRoot = async () => mkdtemp(join(await realpath(tmpdir()), ROOT_PREFIX));

const xdg = (appRoot: string) => ({
  XDG_CONFIG_HOME: join(appRoot, "config"),
  XDG_DATA_HOME: join(appRoot, "data"),
  XDG_STATE_HOME: join(appRoot, "state"),
  XDG_CACHE_HOME: join(appRoot, "cache"),
});

// The plugin this checkout builds; a scenario may load a copy of it (fixtures/install.ts).
export const PLUGIN = join(CHECKOUT, "plugin");

const writeAppConfig = async (
  appRoot: string,
  servicePort: number,
  place: PluginPlace,
  plugin: string,
) => {
  const folder = join(appRoot, "config", "opencode");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "service.json"), JSON.stringify({ port: servicePort }));
  const options = { node: await recordingNode(appRoot), ...place };
  const plugins = [join(CHECKOUT, "e2e", "driver"), { package: plugin, options }];
  await writeFile(join(folder, "opencode.json"), JSON.stringify({ plugins }, null, 2));
  await skipOnboarding(appRoot);
};

// The app's first launch makes a "Default Project" in Electron's documents folder, which
// OPENCODE_DESKTOP_TEST_ROOT leaves at the real ~/Documents: the onboarding is marked done in the
// app's own settings under the root (desktop/opencode.settings), so nothing lands in the real home.
const skipOnboarding = async (appRoot: string) => {
  const desktop = join(appRoot, "desktop");
  await mkdir(desktop, { recursive: true });
  await writeFile(
    join(desktop, "opencode.settings"),
    JSON.stringify({ firstLaunchOnboardingComplete: true }, null, 2),
  );
};

// The app opens this project at launch (a deep link, which it asks to confirm: acceptProject), so
// its location is under the root, never the real home it changes to when it has none.
const openProjectLink = (directory: string) =>
  `opencode://open-project?directory=${encodeURIComponent(directory)}`;

// Answers the app's question about the link: open the project.
const acceptProject = async (page: Page) => {
  const button = { selector: '[role="dialog"] button', text: "Open project" };
  await page.waitForTarget(button, 60_000);
  await page.click(button);
};

// The Node the plugin runs the CLI with: this one, behind a script that first appends the call's
// arguments to the calls file (calls.ts), one record per call in a single write, then acts on the
// faults a scenario set (faults.ts).
export const recordingNode = async (appRoot: string) => {
  const script = join(appRoot, "node");
  const lines = [
    "#!/bin/sh",
    `record=$(printf '%s\\037' "$@")`,
    `printf '%s\\036' "$record" >> '${callsFile(appRoot)}'`,
    ...faultScript(appRoot),
    `exec '${process.execPath}' "$@"`,
  ];
  await writeFile(script, `${lines.join("\n")}\n`, { mode: 0o755 });
  return script;
};

export const callsFile = (appRoot: string) => join(appRoot, "cli-calls");

const waitForWindow = async (page: Page, timeoutMs: number) => {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const health = await page.health().catch(() => null);
    if (health !== null && health.windows > 0) return;
    await sleep(500);
  }
  throw new Error(`the app showed no window within ${timeoutMs} ms`);
};

// The isolated service, stopped with its own CLI and folders.
const stopService = async (appRoot: string) => {
  const versions = await readdir(join(appRoot, "desktop", "cli")).catch((): Array<string> => []);
  for (const version of versions) {
    const cli = join(appRoot, "desktop", "cli", version, "opencode-cli");
    await run(cli, ["service", "stop"], {
      env: { ...cleanEnv(), ...xdg(appRoot) },
      timeout: 20_000,
    }).catch(() => null);
  }
};

// Ends everything of the app under `root` and removes the root (with
// OCLEAN_E2E_KEEP=1 the root stays, to look at).
export const teardown = async (root: string, appPid?: number) => {
  if (appPid !== undefined) await stopProcess(appPid, 10_000);
  await stopService(join(root, "app"));
  for (const pid of await processesUnder(root, APP)) await stopProcess(pid, 3_000);
  if (process.env["OCLEAN_E2E_KEEP"] === "1") return;
  if (!root.includes(`/${ROOT_PREFIX}`)) throw new Error(`refusing to remove ${root}`);
  await rm(root, { recursive: true, force: true });
};

// How a scenario starts the app beyond the plugin's place: the faults the CLI wrapper acts on
// (faults.ts), and where the plugin is loaded from (this checkout's, or a copy of it).
export interface LaunchOptions {
  readonly faults?: ReadonlyArray<Fault>;
  readonly plugin?: string;
}

// Starts the app under `root` (made by makeRoot) with the plugin's place,
// and waits for its window.
export const launch = async (
  root: string,
  scenario: string,
  place: PluginPlace,
  { faults = [], plugin = PLUGIN }: LaunchOptions = {},
): Promise<App> => {
  const appRoot = join(root, "app");
  const [servicePort, driverPort] = [await freePort(), await freePort()];
  await writeAppConfig(appRoot, servicePort, place, plugin);
  await setFaults(appRoot, faults);
  const token = randomBytes(24).toString("hex");
  // Only this run's screenshots: an older run's would pass for this one's.
  const artifacts = join(ARTIFACTS, scenario);
  await rm(artifacts, { recursive: true, force: true });
  await mkdir(artifacts, { recursive: true });
  const log = await open(join(artifacts, "app.log"), "w");
  const project = join(root, "project");
  await mkdir(project, { recursive: true });
  const child = spawn(APP, [...APP_SWITCHES, openProjectLink(project)], {
    cwd: root,
    env: {
      ...cleanEnv(),
      OPENCODE_DESKTOP_TEST_ROOT: appRoot,
      OCLEAN_E2E_PORT: String(driverPort),
      OCLEAN_E2E_TOKEN: token,
    },
    stdio: ["ignore", log.fd, log.fd],
  });
  const stop = async () => {
    try {
      await teardown(root, child.pid);
    } finally {
      await log.close();
    }
  };
  const page = new Page({ port: driverPort, token }, artifacts);
  try {
    await waitForWindow(page, 90_000);
    await page.setSize(WINDOW.width, WINDOW.height);
    await acceptProject(page);
  } catch (error) {
    await stop();
    throw error;
  }
  return { root, appRoot, page, calls: callsFile(appRoot), stop };
};
