// Found by the unique root every one of them names in its command line, so nothing else is ever
// touched.
import { execFile } from "node:child_process";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";

const run = promisify(execFile);

// The user's own OpenCode service listens here; the harness never uses it.
const USERS_SERVICE_PORT = 49_374;

const portOnce = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

// A port nothing listens on now.
export const freePort = async (): Promise<number> => {
  const port = await portOnce();
  return port === USERS_SERVICE_PORT || port === 0 ? freePort() : port;
};

interface Listed {
  readonly pid: number;
  readonly parent: number;
  readonly command: string;
}

const listed = async (): Promise<ReadonlyArray<Listed>> => {
  const { stdout } = await run("/bin/ps", ["-axo", "pid=,ppid=,command="], {
    maxBuffer: 16 << 20,
  });
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line);
    if (match === null) return [];
    return [{ pid: Number(match[1]), parent: Number(match[2]), command: match[3] ?? "" }];
  });
};

// The processes whose command line holds `root`, and the `app` processes
// that started them (the app's own command line names no folder), parents
// first.
export const processesUnder = async (root: string, app: string) => {
  const all = await listed();
  const named = all.filter((one) => one.command.includes(root) && one.pid !== process.pid);
  const parents = all.filter(
    (one) => one.command === app && named.some((child) => child.parent === one.pid),
  );
  return [...parents, ...named].map((one) => one.pid);
};

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Asks the process to end, and ends it after `graceMs` if it has not.
export const stopProcess = async (pid: number, graceMs: number) => {
  if (!alive(pid)) return;
  process.kill(pid, "SIGTERM");
  for (let waited = 0; waited < graceMs && alive(pid); waited += 200) await sleep(200);
  if (alive(pid)) process.kill(pid, "SIGKILL");
};
