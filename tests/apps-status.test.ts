// `apps` and `status`: what a client polls and shows. Apps are measured once
// per version; status follows the lock and the newest run.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { Effect } from "effect";
import { AbsolutePath, BundleId } from "../src/domain/primitives.ts";
import { Lock } from "../src/system/Lock.ts";
import { applyNew } from "../src/workflows/apply.ts";
import { listApps } from "../src/workflows/apps.ts";
import { keepApp } from "../src/workflows/keep.ts";
import { status } from "../src/workflows/status.ts";
import { config, DAY, FIGMA, makeWorld, START, WORKSPACE } from "./support/world.ts";

const keptApp = (name: string) => ({
  bundleId: BundleId.make(`com.example.${name}`),
  label: name,
  path: null,
});

describe("apps", () => {
  test("an app is measured once per version, and again when it changes", async () => {
    const env = await makeWorld();
    env.world.apps.set("/Applications/Slack.app", { lastUsed: START, modified: 100, bytes: 500 });
    await env.run(listApps);
    const again = await env.run(listApps);
    assert.deepEqual(env.world.iconsRead, ["/Applications/Slack.app"]);
    assert.equal(again[0]?.icon, "icon of /Applications/Slack.app");

    env.world.apps.set("/Applications/Slack.app", { lastUsed: START, modified: 200, bytes: 800 });
    const updated = await env.run(listApps);
    assert.equal(env.world.iconsRead.length, 2);
    assert.equal(updated[0]?.bytes, 800);
    await env.dispose();
  });

  test("unused apps come first, then the largest; apps.keep marks kept ones by bundle id", async () => {
    const env = await makeWorld();
    const idle = START - 200 * DAY;
    env.world.apps.set("/Applications/Small.app", { lastUsed: START, modified: 1, bytes: 10 });
    env.world.apps.set("/Applications/Large.app", { lastUsed: START, modified: 1, bytes: 900 });
    env.world.apps.set("/Applications/Old.app", { lastUsed: idle, modified: 1, bytes: 5 });
    env.world.apps.set("/Applications/Figma.app", {
      lastUsed: null,
      modified: 1,
      bytes: 1,
      bundleId: FIGMA,
    });
    const apps = await env.run(listApps);
    assert.deepEqual(
      apps.map((app) => [app.name, app.unused, app.kept]),
      [
        ["Old", true, null],
        ["Figma", true, { _tag: "Config" }],
        ["Large", false, null],
        ["Small", false, null],
      ],
    );
    await env.dispose();
  });

  test("apps kept in config and with holds show together, with origin and expiry", async () => {
    const env = await makeWorld();
    const idle = START - 200 * DAY;
    env.world.apps.set("/Applications/Figma.app", {
      lastUsed: idle,
      modified: 1,
      bytes: 4,
      bundleId: FIGMA,
    });
    env.world.apps.set("/Applications/Slack.app", { lastUsed: idle, modified: 1, bytes: 3 });
    env.world.apps.set("/Applications/Zoom.app", { lastUsed: idle, modified: 1, bytes: 2 });
    env.world.apps.set("/Applications/Old.app", { lastUsed: idle, modified: 1, bytes: 1 });
    await env.run(keepApp(keptApp("Slack"), { _tag: "Forever" }, "Gui"));
    await env.run(keepApp(keptApp("Zoom"), { _tag: "For", seconds: 30 * DAY }));
    // Config wins over a hold on the same app.
    await env.run(keepApp({ bundleId: FIGMA, label: "Figma", path: null }, { _tag: "Forever" }));
    const apps = await env.run(listApps);
    assert.deepEqual(
      apps.map((one) => [one.name, one.bundleId, one.kept]),
      [
        ["Figma", FIGMA, { _tag: "Config" }],
        ["Slack", "com.example.Slack", { _tag: "Hold", origin: "Gui", until: null }],
        ["Zoom", "com.example.Zoom", { _tag: "Hold", origin: "Cli", until: START + 30 * DAY }],
        ["Old", "com.example.Old", null],
      ],
    );
    await env.at(START + 31 * DAY);
    const later = await env.run(listApps);
    assert.equal(
      later.find((one) => one.name === "Zoom")?.kept,
      null,
      "an expired hold keeps nothing",
    );
    await env.dispose();
  });
});

describe("status", () => {
  test("without runs: nothing is running and there is no newest run", async () => {
    const env = await makeWorld();
    assert.deepEqual(await env.run(status), {
      running: false,
      sessions: {},
      sessionDir: config.sessionDir,
      diskStrip: true,
      latest: null,
    });
    await env.dispose();
  });

  test("a held lock reads as running", async () => {
    const env = await makeWorld();
    const seen = await env.run(
      Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* Lock).acquire;
          return yield* status;
        }),
      ),
    );
    assert.equal(seen.running, true);
    assert.equal((await env.run(status)).running, false);
    await env.dispose();
  });

  test("the newest run's waiting steps are counted with what they free", async () => {
    const env = await makeWorld();
    env.world.add(`${WORKSPACE}/tutorials/a`, 120, START, { bytes: 4000 });
    env.world.add(`${WORKSPACE}/tutorials/b`, 120, START, { bytes: 6000 });
    await env.run(
      applyNew(
        { _tag: "Project", path: AbsolutePath.make(`${WORKSPACE}/tutorials`) },
        { _tag: "NewSession" },
      ),
    );
    const seen = await env.run(status);
    assert.deepEqual(seen.sessions, { ses_1: "r1" });
    const latest = seen.latest;
    assert.equal(latest?.status, "AwaitingConsent");
    assert.equal(latest?.awaiting, 2);
    assert.equal(latest?.frees, 10_000);
    assert.equal(latest?.decided, 0);
    assert.equal(latest?.configChanged, false);
    await env.dispose();
  });
});
