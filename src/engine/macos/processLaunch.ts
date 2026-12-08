// What ends a running process, from the process table alone (pid, parent, executable): the Quit of
// the app launchd started it under, nothing (a system extension, a privileged helper, a service
// launchd keeps, or macOS's own daemons), whoever else started it, or the host that runs this
// program. "Quit" reaches only
// an app's own processes: Docker Desktop's app is the bundle inside Docker.app, Cloudflare WARP's
// daemon and Tailscale's network extension outlive their apps' Quit.
// Tests: tests/process-launch.test.ts; the guards that read it: tests/oracles/guards.oracle.test.ts (G1).
import { AbsolutePath } from "../../domain/primitives.ts";
import type { Launch } from "../guardEval.ts";

export interface Row {
  readonly ppid: number;
  // The executable's path, as ps's comm says it.
  readonly exe: string;
}

// An app's main executable: `<bundle>.app/Contents/MacOS/<name>`, the innermost bundle.
const APP_MAIN = /^(\/.*\.app)\/Contents\/MacOS\/[^/]+$/;

const appMainOf = (exe: string) => APP_MAIN.exec(exe)?.[1] ?? null;

// The outermost app a path is inside, by name ("Cloudflare WARP"); null outside any.
const outerAppName = (exe: string) => /\/([^/]+)\.app\//.exec(exe)?.[1] ?? null;

const nameOf = (exe: string) => exe.slice(exe.lastIndexOf("/") + 1);

// The topmost ancestor below launchd (or the first whose parent is not listed).
const rootOf = (pid: number, rows: ReadonlyMap<number, Row>) => {
  const seen = new Set<number>();
  let at = pid;
  for (;;) {
    const up = rows.get(at)?.ppid;
    if (up === undefined || up <= 1 || !rows.has(up) || seen.has(up)) return at;
    seen.add(at);
    at = up;
  }
};

const appNameOf = (exe: string) => {
  const main = appMainOf(exe);
  return main === null ? nameOf(exe) : nameOf(main).replace(/\.app$/, "");
};

// Where macOS keeps its own programs (the sealed system volume, the BSD tools, Apple's extras).
const MACOS = [
  "/System/",
  "/usr/libexec/",
  "/usr/sbin/",
  "/usr/bin/",
  "/sbin/",
  "/bin/",
  "/Library/Apple/",
];

const isMacOs = (exe: string) => MACOS.some((root) => exe.startsWith(root));

const backgroundKind = (exe: string) => {
  if (exe.startsWith("/Library/SystemExtensions/")) return "SystemExtension";
  if (exe.startsWith("/Library/PrivilegedHelperTools/")) return "PrivilegedHelper";
  return "Service";
};

// The bundle a path is inside, the innermost (a helper's own); null outside any.
const innerBundleOf = (exe: string) => {
  const at = exe.lastIndexOf(".app/");
  return at === -1 || !exe.startsWith("/") ? null : exe.slice(0, at + ".app".length);
};

// What runs this program: its ancestors, and every process inside an ancestor's app bundle (the
// app the panel is in and its helpers; the terminal). What they merely started is not the host.
const hostOf = (rows: ReadonlyMap<number, Row>, own: number) => {
  const ancestors = new Map<number, string>();
  for (let at = rows.get(own)?.ppid; at !== undefined && at > 1 && !ancestors.has(at);) {
    const row = rows.get(at);
    if (row === undefined) break;
    ancestors.set(at, row.exe);
    at = row.ppid;
  }
  const bundles = [...ancestors.values()].flatMap((exe) => {
    const bundle = innerBundleOf(exe);
    return bundle === null ? [] : [bundle];
  });
  return (pid: number, exe: string): string | null => {
    const bundle = bundles.find((one) => exe.startsWith(`${one}/`));
    if (bundle !== undefined) return nameOf(bundle).replace(/\.app$/, "");
    return ancestors.has(pid) ? appNameOf(exe) : null;
  };
};

// A process launchd started under an app, or from macOS's own programs; null for neither.
// macOS's own (akd, geod, mediaanalysisd; NotificationCenter and the Dock of /System/Library): no
// Quit ends it, and macOS starts it again.
const launchedAs = (exe: string, rootExe: string): Launch | null => {
  const app = appMainOf(rootExe);
  if (app !== null && exe.startsWith(`${app}/`)) {
    return app.startsWith("/System/Library/")
      ? { _tag: "System", name: appNameOf(rootExe) }
      : { _tag: "App", bundle: AbsolutePath.make(app) };
  }
  const own = exe === "" ? rootExe : exe;
  return app === null && isMacOs(rootExe === "" ? exe : rootExe)
    ? { _tag: "System", name: nameOf(own) }
    : null;
};

// Not the host's, no app's, not macOS's: a background helper, or what something else started.
const startedAs = (pid: number, root: number, exe: string, rootExe: string): Launch => {
  const kind = backgroundKind(exe === "" ? rootExe : exe);
  const underAnApp = appMainOf(rootExe) === null && outerAppName(rootExe) !== null;
  if (kind !== "Service" || root === pid || underAnApp) {
    return { _tag: "Background", kind, app: outerAppName(exe) ?? outerAppName(rootExe) };
  }
  return { _tag: "Started", by: appNameOf(rootExe) };
};

// What ends each process; `own` is this program's pid.
export const launches = (
  rows: ReadonlyMap<number, Row>,
  own: number,
): ((pid: number) => Launch) => {
  const host = hostOf(rows, own);
  return (pid) => {
    const exe = rows.get(pid)?.exe ?? "";
    const hosting = host(pid, exe);
    if (hosting !== null) return { _tag: "Host", name: hosting };
    const root = rootOf(pid, rows);
    const rootExe = rows.get(root)?.exe ?? "";
    return launchedAs(exe, rootExe) ?? startedAs(pid, root, exe, rootExe);
  };
};
