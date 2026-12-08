// Each automation is a shell action that runs the CLI itself, so it runs whether or not a window or
// the plugin is up, and the CLI stays the only writer of the database. Found by its name; switching
// off deletes it. Nothing here switches one on except the owner's own setSchedule.
import type { Plugin } from "@opencode/plugin/effect";
import { DateTime, Effect } from "effect";
import { type CliOptions, envWords } from "../cli.ts";
import type { Schedule, ScheduleKind, ScheduleView } from "../rpc.ts";
import { createAutomation, deleteAutomation, listAutomations } from "./opencode.ts";

const NAMES: Record<ScheduleKind, string> = {
  Run: "Mac cleanup (daily)",
  Measure: "Mac cleanup (measure disk)",
};

const DEFAULT_TIMES: Record<ScheduleKind, string> = { Run: "12:30", Measure: "09:00" };

const ARGS: Record<ScheduleKind, ReadonlyArray<string>> = {
  Run: ["apply", "--new-session"],
  Measure: ["measure"],
};

// An automation as the schedule reads it.
export interface AutomationEntry {
  readonly id: string;
  readonly name: string;
  // The cron of a cron trigger; null for any other trigger.
  readonly cron: string | null;
  readonly nextDueAt: number | null;
  readonly lastRunAt: number | null;
  readonly lastOutcome: string | null;
}

export interface NewAutomation {
  readonly name: string;
  readonly cron: string;
  readonly command: string;
}

export interface AutomationPorts {
  readonly list: Effect.Effect<ReadonlyArray<AutomationEntry>, { readonly message: string }>;
  readonly create: (input: NewAutomation) => Effect.Effect<void, { readonly message: string }>;
  readonly remove: (id: string) => Effect.Effect<void, { readonly message: string }>;
}

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

export const commandOf = (options: CliOptions, kind: ScheduleKind) =>
  [
    ...envWords(options),
    options.node,
    options.main,
    ...ARGS[kind],
    ...(options.config === undefined ? [] : ["--config", options.config]),
  ]
    .map((part) => quote(part))
    .join(" ");

// "30 12 * * *" ⇄ "12:30".
const timeOf = (cron: string, fallback: string) => {
  const [minute, hour] = cron.split(" ");
  return minute !== undefined && hour !== undefined
    ? `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`
    : fallback;
};

export const cronOf = (time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return `${minute ?? 0} ${hour ?? 12} * * *`;
};

const ours = (ports: AutomationPorts, kind: ScheduleKind) =>
  Effect.map(ports.list, (all) => all.filter((entry) => entry.name === NAMES[kind]));

export const readSchedule = (ports: AutomationPorts, kind: ScheduleKind) =>
  Effect.map(ours(ports, kind), (found): ScheduleView => {
    const entry = found[0];
    if (entry === undefined || entry.cron === null) {
      return {
        enabled: false,
        time: DEFAULT_TIMES[kind],
        nextDueAt: null,
        lastRunAt: null,
        lastOutcome: null,
      };
    }
    return {
      enabled: true,
      time: timeOf(entry.cron, DEFAULT_TIMES[kind]),
      nextDueAt: entry.nextDueAt,
      lastRunAt: entry.lastRunAt,
      lastOutcome: entry.lastOutcome,
    };
  });

// Replaces the kind's automation with the one wanted, or none.
export const writeSchedule = (
  ports: AutomationPorts,
  options: CliOptions,
  kind: ScheduleKind,
  wanted: Schedule,
) =>
  Effect.gen(function* () {
    const found = yield* ours(ports, kind);
    yield* Effect.forEach(found, (entry) => ports.remove(entry.id));
    if (wanted.enabled) {
      yield* ports.create({
        name: NAMES[kind],
        cron: cronOf(wanted.time),
        command: commandOf(options, kind),
      });
    }
    return yield* readSchedule(ports, kind);
  });

const millis = (at: DateTime.Utc | undefined) =>
  at === undefined ? null : DateTime.toEpochMillis(at);

// The automations OpenCode keeps, for the plugin.
export const automationPorts = (ctx: Plugin.Context): AutomationPorts => ({
  list: listAutomations(ctx).pipe(
    Effect.map((all) =>
      all.map((entry) => ({
        id: String(entry.id),
        name: entry.name,
        cron: entry.trigger.type === "cron" ? entry.trigger.cron : null,
        nextDueAt: millis(entry.nextDueAt),
        lastRunAt: millis(entry.lastRunAt),
        lastOutcome: entry.lastOutcome ?? null,
      })),
    ),
  ),
  create: (input) =>
    createAutomation(ctx, {
      name: input.name,
      trigger: { type: "cron", cron: input.cron },
      action: { type: "shell", command: input.command },
    }),
  remove: (id) => deleteAutomation(ctx, id),
});
