// A scenario starts a world with startOnFixture("<name>"), opens the panel with disk.open(), ends
// with finish(running) in afterAll, and finds elements by role, label, text or data attribute
// (lint local/no-class-selector). A bug it found that is not fixed yet goes in known.ts.
import { cp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConsoleMessage } from "../driver/src/protocol.ts";
import type { Install } from "../fixtures/install.ts";
import { buildWorld, type World } from "../fixtures/world.ts";
import {
  type App,
  launch,
  type LaunchOptions,
  makeRoot,
  type PluginPlace,
  teardown,
} from "./app.ts";
import { Disk } from "./disk.ts";
import type { Fault } from "./faults.ts";

export interface Running {
  readonly app: App;
  readonly disk: Disk;
}

export interface Fixture extends Running {
  readonly world: World;
  // The cleanup installed in the world, when the scenario asked for it.
  readonly install: Install | null;
}

// Errors our plugin wrote: from its bundle, or naming it.
export const isOurs = (message: ConsoleMessage) =>
  message.level === "error" &&
  /mac-cleanup|gui-experimental|MacCleanup|oclean/i.test(`${message.source} ${message.message}`);

// Starts the app with the plugin's place, under a root of its own.
export const start = async (
  root: string,
  scenario: string,
  place: PluginPlace,
  options: LaunchOptions = {},
) => {
  try {
    const app = await launch(root, scenario, place, options);
    return { app, disk: new Disk(app.page) } satisfies Running;
  } catch (error) {
    await teardown(root);
    throw error;
  }
};

// A fixture world and the app on it, confined to the world's home; with `install`, the app runs
// the cleanup from what it installs in the world's home (fixtures/install.ts: a copy of this
// checkout, or the packed package in a project's node_modules).
export const startOnFixture = async (
  scenario: string,
  faults: ReadonlyArray<Fault> = [],
  { install: installer }: { readonly install?: (home: string) => Promise<Install> } = {},
): Promise<Fixture> => {
  const root = await makeRoot();
  const made = await Promise.resolve()
    .then(async () => {
      const world = await buildWorld(root);
      return { world, install: installer === undefined ? null : await installer(world.home) };
    })
    .catch(async (error: unknown) => {
      await teardown(root);
      throw error;
    });
  const { world, install } = made;
  const place = { config: world.config, home: world.home };
  const running = await start(root, scenario, place, {
    faults,
    ...(install === null ? {} : { plugin: install.plugin }),
  });
  return { ...running, world, install };
};

// Reads what is left of the console, keeps all of it beside the screenshots with the fixture's
// local diagnostics (its logs/: what `cleanup debug` reads, after the fixture is gone), stops the
// app, and returns our plugin's errors.
export const finish = async (running: Running | Fixture) => {
  const { page } = running.app;
  try {
    await page.drainConsole().catch(() => []);
    await writeFile(join(page.artifacts, "console.json"), JSON.stringify(page.console, null, 2));
    return page.console.filter((message) => isOurs(message));
  } finally {
    // Before the app stops: stopping removes the fixture.
    if ("world" in running) {
      await cp(join(running.world.state, "logs"), join(page.artifacts, "logs"), {
        recursive: true,
      }).catch(() => null);
    }
    await running.app.stop();
  }
};
