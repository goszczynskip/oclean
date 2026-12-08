// What the box over the bottom bar (the annex) shows: why no run may start, the apps to close, or
// one other ask. It holds no option buttons (owner decision 2026-12-06): what can be done about it
// is the bottom bar's (dockBarModel.ts); an app's row has its own small Close, nothing else.
import type { Ask, AskApp } from "../../rpc.ts";
import type { ChosenAction } from "./cleanModel.ts";
import { type AppEntry, type AskEntry, appsAskOf, type Pending } from "./gateModel.ts";

export type Annex =
  | { readonly _tag: "None" }
  // No run may start from the measurement: why.
  | { readonly _tag: "Refused"; readonly why: string }
  | {
      readonly _tag: "Apps";
      // The open apps ask; null once every app was closed from its row (the bar's Clean starts).
      readonly entry: AskEntry | null;
      readonly apps: ReadonlyArray<AppEntry>;
      // A row's Close asks the server part to close that app alone (before a run only).
      readonly rowClose: boolean;
      // What the chosen actions free, all of them and without the apps still open.
      readonly frees: number;
      readonly freesWithout: number;
      // Something would still be cleaned without the apps still open.
      readonly cleansWithout: boolean;
      // Asks after this one.
      readonly more: number;
    }
  | { readonly _tag: "Ask"; readonly entry: AskEntry; readonly more: number }
  // After a run: deleting for good what it put in the Trash, to confirm.
  | { readonly _tag: "EmptyTrash"; readonly words: string };

export const NO_ANNEX: Annex = { _tag: "None" };

const freed = (chosen: ReadonlyArray<ChosenAction>) =>
  chosen.reduce((sum, action) => sum + action.frees, 0);

const appRows = (apps: ReadonlyArray<AskApp>, working: boolean): ReadonlyArray<AppEntry> =>
  apps.map((app) => ({ app, status: working ? "Closing" : "Open", message: null }));

// Asks are answered first to last (what is in the way first, the confirm last).
const firstOf = (asks: ReadonlyArray<AskEntry>) => asks[0];

// Before a run: Clean's gate. The apps' rows show while the apps ask is open, and after every app
// was closed from its row until the bar's Clean.
export const gateAnnex = (pending: Pending, asks: ReadonlyArray<AskEntry>): Annex => {
  const first = firstOf(asks);
  const apps = appsAskOf(asks);
  const showApps =
    pending.apps.length > 0 && (first === apps || (first === undefined && pending.hold));
  if (showApps) {
    const steps = new Set(apps?.ask.steps ?? []);
    const without = pending.chosen.filter((action) => !steps.has(action.id));
    return {
      _tag: "Apps",
      entry: apps ?? null,
      apps: pending.apps,
      rowClose: true,
      frees: freed(pending.chosen),
      freesWithout: freed(without),
      cleansWithout: without.length > 0,
      more: Math.max(0, asks.length - (apps === undefined ? 0 : 1)),
    };
  }
  return first === undefined ? NO_ANNEX : { _tag: "Ask", entry: first, more: asks.length - 1 };
};

// A run's asks: the apps ask lists its apps (the bar answers it, no row's Close).
export const runAnnex = (asks: ReadonlyArray<AskEntry>): Annex => {
  const first = firstOf(asks);
  if (first === undefined) return NO_ANNEX;
  const more = asks.length - 1;
  const apps = first.ask.apps;
  if (apps === undefined) return { _tag: "Ask", entry: first, more };
  return {
    _tag: "Apps",
    entry: first,
    apps: appRows(apps, first.phase._tag === "Working"),
    rowClose: false,
    frees: 0,
    freesWithout: 0,
    cleansWithout: false,
    more,
  };
};

export interface AnnexInput {
  // Why no run may start from the measurement shown; null when one may.
  readonly refusal: string | null;
  // Clean's gate, while it asks; null otherwise.
  readonly pending: Pending | null;
  readonly asks: ReadonlyArray<AskEntry>;
  // The owner asked to empty what the run shown put in the Trash: what is to confirm.
  readonly emptyTrash?: string | null;
}

export const annexOf = (input: AnnexInput): Annex => {
  if (input.emptyTrash !== undefined && input.emptyTrash !== null) {
    return { _tag: "EmptyTrash", words: input.emptyTrash };
  }
  if (input.pending !== null) return gateAnnex(input.pending, input.asks);
  if (input.asks.length > 0) return runAnnex(input.asks);
  return input.refusal === null ? NO_ANNEX : { _tag: "Refused", why: input.refusal };
};

// The ask's title as the annex says it: the apps ask has one line for all of it.
export const APPS_TITLE = "Close these apps to clean them";

export const annexTitle = (ask: Ask) => (ask.apps === undefined ? ask.title : APPS_TITLE);
