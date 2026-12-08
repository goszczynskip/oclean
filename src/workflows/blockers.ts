// The preflight probes only what the chosen actions' guards name, each once, and changes nothing.
// Resolving quits an app as its Quit menu does (never forced); a plain process is the owner's to end.
import { Effect, Schema } from "effect";
import type { AppClosed, Ask } from "../domain/ask.ts";
import { type Blocker, BlockerId, blockedBy } from "../domain/blocker.ts";
import type { MeasureSnapshotId } from "../domain/primitives.ts";
import { blockersOf } from "../engine/blockers.ts";
import { Refused } from "../errors.ts";
import { Store } from "../store/Store.ts";
import type { Selection } from "../engine/selection.ts";
import { selectedActions } from "./selected.ts";
import { AppControl } from "../system/AppControl.ts";
import { prepareApps } from "./prepare.ts";
import { blockerAsks } from "./askDerive.ts";
import { startRefusal } from "./fromMeasure.ts";

export interface Withheld {
  readonly actions: ReadonlyArray<string>;
  readonly reason: string;
}

export interface Preflight {
  readonly asks: ReadonlyArray<Ask>;
  // Left out, never asked: the host is in their way.
  readonly withheld: ReadonlyArray<Withheld>;
  // Why no run may start from the measurement now (fromMeasure.ts startRefusal); nothing else is
  // looked at then.
  readonly refusal: string | null;
}

interface Found {
  readonly action: string;
  readonly driver: string;
  readonly blockers: ReadonlyArray<Blocker>;
}

// One ask per driver and blocker, with every action it holds back, in the order found; every app
// to close in one ask (askDerive.ts blockerAsks).
export const grouped = (found: ReadonlyArray<Found>): ReadonlyArray<Ask> => {
  const byKey = new Map<string, { driver: string; blocker: Blocker; steps: Array<string> }>();
  for (const { action, driver, blockers } of found) {
    for (const blocker of blockers) {
      const key = `${driver}\n${blocker.id}`;
      const group = byKey.get(key) ?? { driver, blocker, steps: [] };
      group.steps.push(action);
      byKey.set(key, group);
    }
  }
  return blockerAsks(null, [...byKey.values()]);
};

// The withheld actions, one entry per reason.
const withheldOf = (held: ReadonlyArray<{ action: string; reason: string }>) =>
  [...Map.groupBy(held, (one) => one.reason)].map(([reason, all]) => ({
    reason,
    actions: all.map((one) => one.action),
  }));

const noMeasurement = (snapshot: MeasureSnapshotId) =>
  new Refused({ message: `there is no measurement ${snapshot}` });

// Asks, in order: may a run start from the measurement at all; then, for each chosen action,
// whether the host is in its way (withheld), then what the owner can deal with (asks).
export const preflight = (snapshot: MeasureSnapshotId, select: Selection) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const measured = yield* store.measuredActs(snapshot, []);
    if (measured === null) return yield* noMeasurement(snapshot);
    const refusal = yield* startRefusal(measured.snapshot);
    if (refusal !== null) return { asks: [], withheld: [], refusal } satisfies Preflight;
    const ids = yield* selectedActions(snapshot, select);
    const acts = yield* store.measuredActs(snapshot, [...new Set(ids)]);
    if (acts === null) return yield* noMeasurement(snapshot);
    const found = yield* Effect.forEach(acts.actions, (action) =>
      blockersOf(action.act?.guards ?? []).pipe(
        Effect.map((inTheWay) => ({ action: action.id, driver: action.owner.driver, inTheWay })),
      ),
    );
    const asked = found.flatMap(({ action, driver, inTheWay }) =>
      inTheWay._tag === "Blockers" ? [{ action, driver, blockers: inTheWay.blockers }] : [],
    );
    const held = found.flatMap(({ action, inTheWay }) =>
      inTheWay._tag === "Withheld" ? [{ action, reason: inTheWay.reason }] : [],
    );
    return { asks: grouped(asked), withheld: withheldOf(held), refusal: null } satisfies Preflight;
  });

export interface Resolved {
  readonly resolved: boolean;
  // What happened, in words.
  readonly message: string;
  // How each app asked to close went; absent when no app was.
  readonly apps?: ReadonlyArray<AppClosed> | undefined;
}

const decodeId = Schema.decodeUnknownEffect(BlockerId);

// Closes the apps as their profiles say, all at once: resolved when every one closed; what
// happened to each, a line each.
export const prepareResolved = (bundleIds: ReadonlyArray<string>) =>
  Effect.map(prepareApps(bundleIds), (prepared) => ({
    resolved: prepared.every((one) => one.closed),
    message: prepared.map((one) => one.message).join("\n"),
    closed: prepared.filter((one) => one.closed).map((one) => one.bundleId),
    apps: prepared.map(({ bundleId, outcome, message }): AppClosed => ({
      bundleId,
      outcome,
      message,
    })),
  }));

export const resolveBlocker = (given: string) =>
  Effect.gen(function* () {
    const id = yield* decodeId(given).pipe(
      Effect.mapError(() => new Refused({ message: `${given} names no blocker` })),
    );
    const blocked = blockedBy(id);
    if (blocked._tag === "Process") {
      return {
        resolved: false,
        message: `end ${blocked.name} yourself, then try again`,
      } satisfies Resolved;
    }
    if (blocked._tag === "App") return yield* prepareResolved([blocked.bundleId]);
    return yield* (yield* AppControl).shutdownSimulators.pipe(
      Effect.as<Resolved>({ resolved: true, message: "simulators shut down" }),
      Effect.catch((error) =>
        Effect.succeed<Resolved>({ resolved: false, message: error.message }),
      ),
    );
  });
