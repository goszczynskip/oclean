// Where diagnostics are kept, and for how long. Every process of the program (each CLI command, the
// plugin's server part) appends to one file per day and signal under the state folder's `logs/`:
//   <state>/logs/2026-12-05.logs.jsonl     log records (OTLP/JSON ExportLogsServiceRequest lines)
//   <state>/logs/2026-12-05.traces.jsonl   spans (ExportTraceServiceRequest lines)
//   <state>/logs/2026-12-05.metrics.jsonl  metric deltas (ExportMetricsServiceRequest lines)
// A line is written with one append, so processes writing at once never mix their lines. Nothing
// here is sent anywhere (tests/telemetry-no-network.test.ts).
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

export type Signal = "logs" | "traces" | "metrics";

export const SIGNALS: ReadonlyArray<Signal> = ["logs", "traces", "metrics"];

// Kept for 14 days or until they take 200 MB, whichever comes first: the oldest go first.
export interface Retention {
  readonly days: number;
  readonly bytes: number;
}

export const RETENTION: Retention = { days: 14, bytes: 200 * 1024 * 1024 };

const NAME = /^(\d{4}-\d{2}-\d{2})\.(logs|traces|metrics)\.jsonl$/u;

const dayOf = (atMs: number) => new Date(atMs).toISOString().slice(0, 10);

export const fileFor = (dir: string, signal: Signal, atMs: number) =>
  join(dir, `${dayOf(atMs)}.${signal}.jsonl`);

interface Kept {
  readonly path: string;
  readonly signal: Signal;
  readonly bytes: number;
  readonly modifiedMs: number;
}

// The diagnostics files in `dir`, the newest first; none when there is no folder.
export const keptFiles = (dir: string): ReadonlyArray<Kept> => {
  let names: ReadonlyArray<string>;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .flatMap((name): Array<Kept> => {
      const match = NAME.exec(name);
      if (match === null) return [];
      const path = join(dir, name);
      try {
        const stat = statSync(path);
        return [{ path, signal: match[2] as Signal, bytes: stat.size, modifiedMs: stat.mtimeMs }];
      } catch {
        return [];
      }
    })
    .toSorted((a, b) => b.modifiedMs - a.modifiedMs || b.path.localeCompare(a.path));
};

// Removes what is past the retention: files last written more than `days` ago, then the oldest
// until the rest fit in `bytes`. Says which it removed.
export const prune = (dir: string, nowMs: number, retention: Retention = RETENTION) => {
  const cutoff = nowMs - retention.days * 24 * 60 * 60 * 1000;
  const removed: Array<string> = [];
  let total = 0;
  for (const file of keptFiles(dir)) {
    if (file.modifiedMs < cutoff || total + file.bytes > retention.bytes) {
      rmSync(file.path, { force: true });
      removed.push(file.path);
    } else {
      total += file.bytes;
    }
  }
  return removed;
};

// Appends lines in one write; the folder is made the first time.
export const appendLines = (file: string, lines: ReadonlyArray<string>) => {
  if (lines.length === 0) return;
  const text = `${lines.join("\n")}\n`;
  try {
    appendFileSync(file, text);
  } catch {
    mkdirSync(join(file, ".."), { recursive: true });
    appendFileSync(file, text);
  }
};

// Every line of a signal's files, the oldest file first.
export const linesOf = (dir: string, signal: Signal): ReadonlyArray<string> =>
  keptFiles(dir)
    .filter((file) => file.signal === signal)
    .toReversed()
    .flatMap((file) => readFileSync(file.path, "utf8").split("\n"))
    .filter((line) => line.trim() !== "");
