// A real app for a fixture's app bundle, built in the scenario's root: a Cocoa app with no window
// that answers its Quit as `<Applications>/<Name>.mode` says: "quit" (default), "refuse" (it
// cancels, as an app whose owner cancelled a save does) or "hang" (it never answers, as an app
// showing a "Quit?" or "Save?" dialog). Only this scenario's own apps ever run or are asked to
// quit; nothing of the owner's is touched.
import { execFile } from "node:child_process";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const SOURCE = String.raw`
import Cocoa
final class Delegate: NSObject, NSApplicationDelegate {
  func mode() -> String {
    let bundle = Bundle.main.bundleURL
    let file = bundle.deletingLastPathComponent()
      .appendingPathComponent(bundle.deletingPathExtension().lastPathComponent + ".mode")
    return (try? String(contentsOf: file, encoding: .utf8))?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? "quit"
  }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    switch mode() {
    case "refuse": return .terminateCancel
    case "hang": return .terminateLater
    default: return .terminateNow
    }
  }
}
let app = NSApplication.shared
let delegate = Delegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
`;

export type QuitMode = "quit" | "refuse" | "hang";

// Builds the app's executable once in `root`; null when this Mac has no Swift compiler. A build
// that fails otherwise fails the scenario, with why.
export const buildQuitApp = async (root: string): Promise<string | null> => {
  const found = await run("/usr/bin/xcrun", ["--find", "swiftc"]).catch(() => null);
  if (found === null) return null;
  const source = join(root, "quitapp.swift");
  const binary = join(root, "quitapp");
  await writeFile(source, SOURCE);
  await run(found.stdout.trim(), ["-O", source, "-o", binary], { timeout: 300_000 });
  return binary;
};

// Makes the fixture's app bundle run the real app (signed ad hoc), answering its Quit as `mode`.
export const makeReal = async (binary: string, home: string, name: string, mode: QuitMode) => {
  const bundle = join(home, "Applications", `${name}.app`);
  await copyFile(binary, join(bundle, "Contents", "MacOS", name));
  await run("/usr/bin/codesign", ["-s", "-", "--force", bundle]);
  await setMode(home, name, mode);
  return bundle;
};

export const setMode = (home: string, name: string, mode: QuitMode) =>
  writeFile(join(home, "Applications", `${name}.mode`), `${mode}\n`);

// Starts it in the background, as the owner would open it.
export const launchApp = (bundle: string) => run("/usr/bin/open", ["-g", "-n", bundle]);

// The pids of the app running from this bundle.
export const pidsOf = async (bundle: string): Promise<ReadonlyArray<number>> => {
  const { stdout } = await run("/bin/ps", ["-axo", "pid=,comm="]);
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    return match !== null && (match[2] ?? "").startsWith(`${bundle}/`) ? [Number(match[1])] : [];
  });
};
