// A slow, failing or once-only CLI, for scenarios of what the panel shows while it waits: the Node
// the plugin is given (app.ts, recordingNode) reads this file before each call, and a call whose
// arguments contain a fault's command waits its delay, then fails with its exit code (0: goes on).
// A fault marked once acts on the first matching call only: the next one answers at once, so a
// later request can overtake an earlier one. Written at any time; the next call reads it.
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface Fault {
  // Words of the call, in order: "measure --latest", "measure --items", "status".
  readonly command: string;
  readonly delaySeconds: number;
  // The CLI's exit code; 0 answers as the CLI does (1 is a plain failure, 3 is "no config").
  readonly exitCode: number;
  readonly once: boolean;
}

export const faultsFile = (appRoot: string) => join(appRoot, "cli-faults");

// The faults from now on; none clears them.
export const setFaults = async (appRoot: string, faults: ReadonlyArray<Fault>) => {
  const file = faultsFile(appRoot);
  await mkdir(dirname(file), { recursive: true });
  const used = await readdir(dirname(file)).catch((): Array<string> => []);
  for (const name of used.filter((one) => one.startsWith("cli-faults.used."))) {
    await rm(join(dirname(file), name), { recursive: true, force: true });
  }
  const lines = faults.map((fault) =>
    [
      fault.command,
      String(fault.delaySeconds),
      String(fault.exitCode),
      fault.once ? "1" : "0",
    ].join("\t"),
  );
  await writeFile(file, lines.map((line) => `${line}\n`).join(""));
};

// The script's part that acts on the faults (POSIX sh); `mkdir` marks a
// once-only fault used atomically, as calls run side by side.
export const faultScript = (appRoot: string) => {
  const file = faultsFile(appRoot);
  return [
    `faults='${file}'`,
    `if [ -f "$faults" ]; then`,
    `  said=" $* "`,
    "  n=0",
    "  while IFS=\"$(printf '\\t')\" read -r command delay code once; do",
    "    n=$((n + 1))",
    `    case "$said" in`,
    `      *" $command "*)`,
    `        if [ "$once" = 1 ]; then mkdir "$faults.used.$n" 2>/dev/null || continue; fi`,
    `        if [ "$delay" != 0 ]; then sleep "$delay"; fi`,
    `        if [ "$code" != 0 ]; then echo "cleanup: injected failure ($command)" >&2; exit "$code"; fi`,
    "        ;;",
    "    esac",
    `  done < "$faults"`,
    "fi",
  ];
};
