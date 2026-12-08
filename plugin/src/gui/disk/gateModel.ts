// Skipping an ask leaves its actions out of this cleanup (a later one proposes them again). When
// what was chosen removes something for good and the server part did not ask, the window asks.
import { human } from "../words.ts";
import type { AppClosed, AppOutcome, Ask, AskApp, AskEffect } from "../../rpc.ts";
import { type ChosenAction, confirmSectionOf } from "./cleanModel.ts";

export type AskPhase =
  | { readonly _tag: "Open" }
  | { readonly _tag: "Working" }
  | { readonly _tag: "Failed"; readonly message: string };

export const OPEN: AskPhase = { _tag: "Open" };
export const WORKING: AskPhase = { _tag: "Working" };

export interface AskEntry {
  readonly ask: Ask;
  readonly phase: AskPhase;
}

// Where an app to close is: not asked yet, being closed, or how asking it went.
export type AppStatus = "Open" | "Closing" | AppOutcome;

export interface AppEntry {
  readonly app: AskApp;
  readonly status: AppStatus;
  // What the server part said of it when it did not close: what the owner can do.
  readonly message: string | null;
}

export interface Pending {
  readonly snapshot: number;
  readonly chosen: ReadonlyArray<ChosenAction>;
  // The server part's asks still open.
  readonly asks: ReadonlyArray<AskEntry>;
  // The owner confirmed what removes for good.
  readonly confirmed: boolean;
  // Every app the apps ask named since Clean, in order, each where it is: one that closed keeps
  // its row (Closed) until the cleaning starts.
  readonly apps: ReadonlyArray<AppEntry>;
  // An app was closed from its row: the cleaning waits for the bar's Clean even once nothing is
  // in the way.
  readonly hold: boolean;
}

// The window's own ask: what removes for good, to confirm.
export const CONFIRM_ASK = "gui:confirm";

const items = (count: number) => (count === 1 ? "1 item" : `${count} items`);

const listed = (chosen: ReadonlyArray<ChosenAction>) => {
  const names = chosen.slice(0, 3).map((action) => `${action.label} (${human(action.frees)})`);
  const more = chosen.length > 3 ? `, and ${chosen.length - 3} more` : "";
  return `${names.join(", ")}${more}`;
};

export const confirmAskOf = (chosen: ReadonlyArray<ChosenAction>): Ask | null => {
  const { destructive, safe, size } = confirmSectionOf(chosen);
  if (destructive.length === 0) return null;
  const safeBytes = safe.reduce((sum, action) => sum + action.frees, 0);
  const safeOption =
    safe.length > 0
      ? [
          {
            id: "safe",
            label: `Clean only the safe ones · ~${human(safeBytes)}`,
            effect: "Skip" as const,
          },
        ]
      : [];
  return {
    id: CONFIRM_ASK,
    run: null,
    driver: null,
    driverLabel: null,
    kind: "Confirm",
    title: `Removes permanently · ${items(destructive.length)} · ${size}`,
    detail:
      "These cannot be brought back from the Trash or downloaded again (a worktree's " +
      `uncommitted changes among them): ${listed(destructive)}.`,
    steps: destructive.map((action) => action.id),
    options: [
      ...safeOption,
      { id: "cancel", label: "Cancel", effect: "Cancel" },
      { id: "confirm", label: "I confirm", effect: "Confirm", primary: true },
    ],
  };
};

const touches = (ask: Ask, chosen: ReadonlyArray<ChosenAction>) =>
  ask.steps.length === 0 || ask.steps.some((id) => chosen.some((action) => action.id === id));

// What is in the way first, what to confirm last.
const ordered = (asks: ReadonlyArray<AskEntry>) => [
  ...asks.filter((entry) => entry.ask.kind !== "Confirm"),
  ...asks.filter((entry) => entry.ask.kind === "Confirm"),
];

// The one ask for every app to close (askDerive.ts): its id changes as apps close.
const APPS_ASK = "blocker:apps:";
const isAppsAsk = (ask: Ask) => ask.id.startsWith(APPS_ASK);

const sameAsk = (was: Ask, now: Ask) => was.id === now.id || (isAppsAsk(was) && isAppsAsk(now));

// The apps ask of these, if one is open.
export const appsAskOf = (asks: ReadonlyArray<AskEntry>): AskEntry | undefined =>
  asks.find((entry) => isAppsAsk(entry.ask));

const FAILED: ReadonlySet<AppStatus> = new Set([
  "Asking",
  "StillRunning",
  "NotPermitted",
  "Refused",
]);

export const didNotClose = (status: AppStatus) => FAILED.has(status);

// One app as a preflight finds it: still in the way or not, and what asking it said, if it was.
const appNow = (
  was: AppEntry | undefined,
  app: AskApp,
  running: boolean,
  said: AppClosed | undefined,
): AppEntry => {
  if (!running) return { app, status: "Closed", message: null };
  // It said it closed, yet it is still in the way.
  if (said !== undefined) {
    const status = said.outcome === "Closed" ? "StillRunning" : said.outcome;
    return { app, status, message: said.message };
  }
  // Being closed by another answer, or how the last answer left it.
  if (was !== undefined && (was.status === "Closing" || didNotClose(was.status))) return was;
  return { app, status: "Open", message: null };
};

// The apps' rows after a preflight: every app named since Clean keeps its row, in order; one the
// apps ask no longer names is closed.
const appsAfter = (
  was: ReadonlyArray<AppEntry>,
  found: ReadonlyArray<Ask>,
  said: ReadonlyArray<AppClosed>,
): ReadonlyArray<AppEntry> => {
  const named = found.find((ask) => isAppsAsk(ask))?.apps ?? [];
  const running = new Set(named.map((app) => app.bundleId));
  const known = new Set(was.map((entry) => entry.app.bundleId));
  const all = [
    ...was.map((entry) => entry.app),
    ...named.filter((app) => !known.has(app.bundleId)),
  ];
  return all.map((app) =>
    appNow(
      was.find((entry) => entry.app.bundleId === app.bundleId),
      app,
      running.has(app.bundleId),
      said.find((one) => one.bundleId === app.bundleId),
    ),
  );
};

// The apps being asked to close now: their rows say so at once.
export const closing = (pending: Pending, bundleIds: ReadonlyArray<string>): Pending => ({
  ...pending,
  apps: pending.apps.map((entry) =>
    bundleIds.includes(entry.app.bundleId) ? { ...entry, status: "Closing", message: null } : entry,
  ),
});

// Answering failed before any app was asked: those set to close are as they were before.
export const notClosing = (pending: Pending, bundleIds: ReadonlyArray<string>): Pending => ({
  ...pending,
  apps: pending.apps.map((entry) =>
    bundleIds.includes(entry.app.bundleId) && entry.status === "Closing"
      ? { ...entry, status: "Open" }
      : entry,
  ),
});

// The apps still in the way, in order.
export const openApps = (pending: Pending): ReadonlyArray<AppEntry> =>
  pending.apps.filter((entry) => entry.status !== "Closed");

// The asks a preflight found, for what is still chosen. One the owner had set to clear and is
// still there says so: with what the server part said of it (each app's outcome), else "Still so";
// the others are as they were.
export const afterPreflight = (
  pending: Pending,
  found: ReadonlyArray<Ask>,
  said: string | null = null,
  apps: ReadonlyArray<AppClosed> = [],
): Pending => {
  const kept = found.filter((ask) => touches(ask, pending.chosen));
  const asks = kept.map((ask): AskEntry => {
    const was = pending.asks.find((entry) => sameAsk(entry.ask, ask));
    if (was?.phase._tag !== "Working") return { ask, phase: was?.phase ?? OPEN };
    return { ask, phase: { _tag: "Failed", message: said ?? `Still so: ${ask.title}.` } };
  });
  return { ...pending, asks: ordered(asks), apps: appsAfter(pending.apps, kept, apps) };
};

// Chosen actions the server part withheld (what runs this panel is in their way), and why.
export interface Withheld {
  readonly actions: ReadonlyArray<string>;
  readonly reason: string;
}

// What is chosen without the withheld actions; what was left out, in words (null: nothing).
export const withoutWithheld = (
  chosen: ReadonlyArray<ChosenAction>,
  withheld: ReadonlyArray<Withheld>,
): { readonly chosen: ReadonlyArray<ChosenAction>; readonly said: string | null } => {
  const out = new Set(withheld.flatMap((one) => one.actions));
  const left = chosen.filter((action) => out.has(action.id));
  if (left.length === 0) return { chosen, said: null };
  const reasons = [...new Set(withheld.map((one) => one.reason))].join("; ");
  const names = left.map((action) => action.label).join(", ");
  return {
    chosen: chosen.filter((action) => !out.has(action.id)),
    said: `Left out of this cleanup: ${names}: ${reasons}.`,
  };
};

export const gateOf = (
  snapshot: number,
  chosen: ReadonlyArray<ChosenAction>,
  found: ReadonlyArray<Ask>,
): Pending =>
  afterPreflight({ snapshot, chosen, asks: [], confirmed: false, apps: [], hold: false }, found);

// Every ask open now, the window's confirm last.
export const asksOf = (pending: Pending): ReadonlyArray<AskEntry> => {
  const serverConfirms = pending.asks.some((entry) => entry.ask.kind === "Confirm");
  const own = pending.confirmed || serverConfirms ? null : confirmAskOf(pending.chosen);
  return own === null ? pending.asks : [...pending.asks, { ask: own, phase: OPEN }];
};

export const withPhase = (pending: Pending, id: string, phase: AskPhase): Pending => ({
  ...pending,
  asks: pending.asks.map((entry) => (entry.ask.id === id ? { ...entry, phase } : entry)),
});

// Skipping the apps ask leaves out the apps still open, with their rows: the cleaning goes on
// without them.
const skip = (pending: Pending, ask: Ask): Pending => {
  const dropped = new Set(ask.steps);
  const chosen = pending.chosen.filter((action) => !dropped.has(action.id));
  return {
    ...pending,
    chosen,
    apps: isAppsAsk(ask) ? [] : pending.apps,
    hold: isAppsAsk(ask) ? false : pending.hold,
    asks: pending.asks
      .filter((entry) => entry.ask.id !== ask.id)
      .filter((entry) => touches(entry.ask, chosen)),
  };
};

// What an option the window answers itself does; null: the cleaning is
// cancelled. Resolve goes to the server part; Try again runs the preflight
// again (askState.ts).
export const answerLocally = (pending: Pending, ask: Ask, effect: AskEffect): Pending | null => {
  if (effect === "Cancel") return null;
  if (effect === "Skip") return skip(pending, ask);
  if (effect === "Confirm") {
    return {
      ...pending,
      confirmed: true,
      asks: pending.asks.filter((entry) => entry.ask.id !== ask.id),
    };
  }
  return pending;
};

// The owner's go after closing apps from their rows: the cleaning may start.
export const go = (pending: Pending): Pending => ({ ...pending, hold: false });

// What comes next: nothing is left to clean, an ask (or the bar's Clean, after a row's Close), or
// the cleaning.
export type GateNext = "Nothing" | "Ask" | "Run";

export const nextOf = (pending: Pending): GateNext => {
  if (pending.chosen.length === 0) return "Nothing";
  return asksOf(pending).length > 0 || pending.hold ? "Ask" : "Run";
};

// Why answering an ask did not work, when it did not.
export const failureOf = (phase: AskPhase): string | null =>
  phase._tag === "Failed" ? phase.message : null;
