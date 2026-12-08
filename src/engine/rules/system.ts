// Mole removes their old files with sudo; here they are reported with the administrator they need
// (AdminRequired), never removed unattended.
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12: lib/clean/system.sh (paths, ages, the live
// powerlog database it never removes). The format and the selection are
// ours. Not ported: /Library/Updates and "/macOS Install Data" (Mole keeps
// them too), macOS installers in /Applications (apps), Time Machine's
// interrupted backups on external disks (not this disk).
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { PathRule } from "../rule.ts";

const DRIVER = DriverId.make("appleData");
const SYSTEM = "lib/clean/system.sh";

const owner = (key: string, label: string) =>
  ({ _tag: "Tool", driver: DRIVER, key: OwnerKey.make(key), label }) as const;

const SYSTEM_LOGS = owner("systemLogs", "System logs");
const SYSTEM_CACHES = owner("systemCaches", "System caches");

// The owners whose every action needs an administrator.
export const adminOwners: ReadonlySet<string> = new Set([SYSTEM_LOGS.key, SYSTEM_CACHES.key]);

interface Spec {
  readonly id: string;
  readonly owner: typeof SYSTEM_LOGS;
  readonly pattern: string;
  readonly line: number;
  readonly hint: string;
}

const report = ({ id, owner: ruleOwner, pattern, line, hint }: Spec): PathRule => ({
  id: RuleId.make(id),
  owner: ruleOwner,
  pattern,
  kind: ruleOwner.key === SYSTEM_LOGS.key ? "Logs" : "Cache",
  regenerates: "Rebuilt",
  risk: "Medium",
  guards: [],
  action: { _tag: "ReportOnly", hint },
  source: `mole:${SYSTEM}:${line}`,
});

const OLD_FILES = "files older than 7 days can go; it needs an administrator";

export const systemRules: ReadonlyArray<PathRule> = [
  report({
    id: "system-caches",
    owner: SYSTEM_CACHES,
    pattern: "/Library/Caches",
    line: 281,
    hint: `*.cache, *.tmp and *.log ${OLD_FILES}.`,
  }),
  report({
    id: "icon-services-store",
    owner: SYSTEM_CACHES,
    pattern: "/Library/Caches/com.apple.iconservices.store",
    line: 581,
    hint: "Rebuilt by macOS after a restart; removing it needs an administrator.",
  }),
  report({
    id: "system-log-folders",
    owner: SYSTEM_LOGS,
    pattern: "/Library/Logs",
    line: 382,
    hint: `Vendors' logs: ${OLD_FILES}.`,
  }),
  report({
    id: "system-diagnostic-reports",
    owner: SYSTEM_LOGS,
    pattern: "/Library/Logs/DiagnosticReports",
    line: 324,
    hint: `Crash reports: ${OLD_FILES}.`,
  }),
  report({
    id: "system-var-log",
    owner: SYSTEM_LOGS,
    pattern: "/private/var/log",
    line: 346,
    hint: `*.log, *.gz, *.asl ${OLD_FILES}.`,
  }),
  report({
    id: "unified-log",
    owner: SYSTEM_LOGS,
    pattern: "/private/var/db/diagnostics",
    line: 787,
    hint: "The unified log: logd rotates it itself; old files need an administrator.",
  }),
  report({
    id: "diagnostic-pipeline",
    owner: SYSTEM_LOGS,
    pattern: "/private/var/db/DiagnosticPipeline",
    line: 804,
    hint: `Diagnostics waiting to be sent: ${OLD_FILES}.`,
  }),
  report({
    id: "powerlog",
    owner: SYSTEM_LOGS,
    pattern: "/private/var/db/powerlog",
    line: 830,
    hint: "Power history: old files need an administrator; the live database never goes.",
  }),
  report({
    id: "memory-exception-reports",
    owner: SYSTEM_LOGS,
    pattern: "/private/var/db/reportmemoryexception",
    line: 889,
    hint: "Memory limit reports: files older than 30 days can go; it needs an administrator.",
  }),
];
