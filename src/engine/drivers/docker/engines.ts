import { Effect, Option, Schema } from "effect";
import { AbsolutePath, type DayCount, type EpochSeconds } from "../../../domain/primitives.ts";
import type { Availability } from "../../../strategy/availability.ts";
import { Host } from "../../host.ts";
import {
  appInstances,
  contextEngine,
  contextInfo,
  type EngineRoot,
  type Instance,
  instanceOwner,
  listContexts,
} from "./instances.ts";
import type { ContextRow } from "./listings.ts";
import { type Detail, detailFrom } from "./detail.ts";
import { DfRow, DfVerbose, pruneEstimates, type PruneEstimate } from "./output.ts";
import { colima, lima, podman } from "./vmEngines.ts";

// The engines' own CLIs: any one of them makes the driver useful.
const TOOLS = ["docker", "colima", "limactl", "podman", "orbctl", "rdctl"] as const;

export const availability = Effect.gen(function* () {
  const host = yield* Host;
  const found = yield* Effect.filter(TOOLS, (tool) => host.onPath(tool));
  if (found.length === 0) {
    return {
      _tag: "Missing",
      hint: "no container engine is installed (docker, Colima, Lima, Podman, OrbStack, Rancher Desktop)",
    } satisfies Availability;
  }
  return { _tag: "Available", version: found.join(", ") } satisfies Availability;
});

// A Linux daemon reached through the default context, with its root folder.
const daemonInstances = (home: AbsolutePath, contexts: ReadonlyArray<ContextRow>) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const row = contexts.find((one) => contextEngine(one, home, host.platform)?.kind === "daemon");
    if (row === undefined) return [];
    const info = yield* contextInfo(row.Name);
    const root = Schema.decodeOption(AbsolutePath)(info?.DockerRootDir ?? "");
    if (info === null || Option.isNone(root) || !(yield* host.exists(root.value))) return [];
    const instance: Instance = {
      kind: "daemon",
      name: row.Name,
      owner: instanceOwner("daemon", row.Name),
      paths: [root.value],
      state: "Running",
      context: row.Name,
      connection: null,
      remove: null,
      lastStart: null,
    };
    return [instance];
  });

interface Engines {
  readonly instances: ReadonlyArray<Instance>;
  readonly roots: ReadonlyArray<EngineRoot>;
}

export const detect = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const contexts = yield* listContexts;
    const [apps, daemons, colimas, limas, podmans] = yield* Effect.all(
      [
        appInstances(home, contexts),
        daemonInstances(home, contexts),
        colima(home, contexts),
        lima(home, contexts),
        podman(home),
      ],
      { concurrency: 5 },
    );
    const vms = [colimas, limas, podmans];
    return {
      instances: [...apps, ...daemons, ...vms.flatMap((engine) => engine.instances)],
      roots: vms.flatMap((engine) => engine.roots),
    } satisfies Engines;
  });

const lines = (text: string) => text.split("\n").filter((line) => line.trim() !== "");

export interface Usage {
  readonly rows: ReadonlyArray<DfRow>;
  readonly prunes: ReadonlyArray<PruneEstimate>;
  // Each image, stopped container, volume and the build cache (detail.ts);
  // null when the listing does not say them.
  readonly detail: Detail | null;
}

// What the engine behind `context` holds now, and what each prune would free;
// null when it does not answer.
export const usage = (context: string, now: EpochSeconds, olderThanDays: DayCount) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const docker = ["docker", "--context", context, "system", "df"] as const;
    const df = yield* host.run([...docker, "--format", "json"]).pipe(Effect.option);
    const verbose = yield* host.run([...docker, "-v", "--format", "json"]).pipe(Effect.option);
    if (Option.isNone(df) || Option.isNone(verbose)) return null;
    const rows = yield* Effect.forEach(lines(df.value), (line) =>
      Schema.decodeEffect(DfRow)(line),
    ).pipe(Effect.option);
    const records = yield* Schema.decodeEffect(DfVerbose)(verbose.value).pipe(Effect.option);
    if (Option.isNone(rows) || Option.isNone(records)) return null;
    return {
      rows: rows.value,
      prunes: pruneEstimates(records.value, now, olderThanDays),
      detail: detailFrom(verbose.value),
    } satisfies Usage;
  });
