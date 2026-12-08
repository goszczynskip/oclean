// What ends a running process, from the process table alone (engine/macos/processLaunch.ts), on a
// table shaped as the owner's Mac had it (2026-12-05, read with ps): the app a Quit ends is the one
// launchd started, Docker Desktop's being the bundle inside Docker.app; Cloudflare WARP's daemon
// and Tailscale's network extension are no app's to quit; a tool a terminal started is the
// terminal's; and what runs the cleanup (OpenCode, its helpers, its service) is the host, never
// what the host's shell merely started.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { launches, type Row } from "../src/engine/macos/processLaunch.ts";

const DOCKER = "/Applications/Docker.app/Contents/MacOS/Docker Desktop.app";
const OPENCODE = "/Applications/OpenCode.app";

const TABLE: ReadonlyArray<readonly [number, number, string]> = [
  [1, 0, "/sbin/launchd"],
  // Docker Desktop: Docker.app starts the app inside it; its GPU helper is that app's child.
  [18040, 1, `${DOCKER}/Contents/MacOS/Docker Desktop`],
  [
    18076,
    18040,
    `${DOCKER}/Contents/Frameworks/Docker Desktop Helper (GPU).app/Contents/MacOS/Docker Desktop Helper (GPU)`,
  ],
  // Docker's privileged helper, Cloudflare WARP's daemon (root, from its Resources), Tailscale's
  // network extension: launchd's, not their apps'.
  [300, 1, "/Library/PrivilegedHelperTools/com.docker.vmnetd"],
  [37527, 1, "/Applications/Cloudflare WARP.app/Contents/Resources/CloudflareWARP"],
  [
    42376,
    1,
    "/Library/SystemExtensions/2035/io.tailscale.ipn.macsys.network-extension.systemextension/Contents/MacOS/io.tailscale.ipn.macsys.network-extension",
  ],
  // Terminal, and xcodebuild started in it.
  [500, 1, "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal"],
  [501, 500, "/bin/zsh"],
  [502, 501, "/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild"],
  // OpenCode: its helper, its service, the cleanup it runs (7), and a shell its service started.
  [72537, 1, `${OPENCODE}/Contents/MacOS/OpenCode`],
  [
    72554,
    72537,
    `${OPENCODE}/Contents/Frameworks/OpenCode Helper (Renderer).app/Contents/MacOS/OpenCode Helper (Renderer)`,
  ],
  [73249, 72537, "/Users/o/Library/Application Support/ai.opencode.desktop/cli/opencode-cli"],
  [7, 73249, "/usr/local/bin/node"],
  [900, 73249, "/bin/zsh"],
  [901, 900, "/bin/sleep"],
  // macOS's own: daemons holding their caches open (run 1, 2026-12-05) and an app of /System/Library.
  [50843, 1, "/System/Library/PrivateFrameworks/AuthKit.framework/Versions/A/Support/akd"],
  [
    99582,
    1,
    "/System/Library/PrivateFrameworks/GeoServices.framework/Versions/A/XPCServices/com.apple.geod.xpc/Contents/MacOS/com.apple.geod",
  ],
  [50699, 1, "/usr/libexec/UserEventAgent"],
  [
    50805,
    1,
    "/System/Library/CoreServices/NotificationCenter.app/Contents/MacOS/NotificationCenter",
  ],
];

const rows = new Map<number, Row>(TABLE.map(([pid, ppid, exe]) => [pid, { ppid, exe }]));
const launchOf = launches(rows, 7);

describe("what ends a running process", () => {
  test("macOS's own processes end with nothing the owner does: daemons, and apps of /System/Library", () => {
    assert.deepEqual(launchOf(50843), { _tag: "System", name: "akd" });
    assert.deepEqual(launchOf(99582), { _tag: "System", name: "com.apple.geod" });
    assert.deepEqual(launchOf(50699), { _tag: "System", name: "UserEventAgent" });
    assert.deepEqual(launchOf(50805), { _tag: "System", name: "NotificationCenter" });
  });

  test("an app's own processes end with its Quit: Docker Desktop is the app inside Docker.app", () => {
    assert.deepEqual(launchOf(18040), { _tag: "App", bundle: DOCKER });
    assert.deepEqual(launchOf(18076), { _tag: "App", bundle: DOCKER });
  });

  test("a privileged helper, a launch daemon and a system extension end with no app's Quit", () => {
    assert.deepEqual(launchOf(300), { _tag: "Background", kind: "PrivilegedHelper", app: null });
    assert.deepEqual(launchOf(37527), {
      _tag: "Background",
      kind: "Service",
      app: "Cloudflare WARP",
    });
    assert.deepEqual(launchOf(42376), { _tag: "Background", kind: "SystemExtension", app: null });
  });

  test("a tool a terminal started is the terminal's: quitting Xcode would not end it", () => {
    assert.deepEqual(launchOf(502), { _tag: "Started", by: "Terminal" });
  });

  test("what runs the cleanup is the host: the app, its helpers, its service; not what they started", () => {
    assert.deepEqual(launchOf(72537), { _tag: "Host", name: "OpenCode" });
    assert.deepEqual(launchOf(72554), { _tag: "Host", name: "OpenCode" });
    assert.deepEqual(launchOf(73249), { _tag: "Host", name: "opencode-cli" });
    assert.deepEqual(launchOf(901), { _tag: "Started", by: "OpenCode" });
  });

  test("run from a terminal, the terminal is the host, and what else it started is not", () => {
    const fromTerminal = launches(
      new Map([...rows, [8, { ppid: 501, exe: "/usr/local/bin/node" }]]),
      8,
    );
    assert.deepEqual(fromTerminal(500), { _tag: "Host", name: "Terminal" });
    assert.deepEqual(fromTerminal(502), { _tag: "Started", by: "Terminal" });
    assert.deepEqual(fromTerminal(72537), { _tag: "App", bundle: OPENCODE });
  });
});
