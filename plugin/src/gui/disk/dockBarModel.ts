// The panel's bottom bar: the one place for the primary action (owner decision 2026-12-06). What
// it says and offers is a pure function of the panel's state and of what the annex over it shows
// (annexModel.ts); nothing else in the panel has a primary button (tests/plugin-disk-bar.test.ts).
// A new state is a new case of DockState; a new annex, a new case of Annex.
// Laws: tests/plugin-disk-bar.test.ts
import type { AskOption } from "../../rpc.ts";
import { human } from "../words.ts";
import type { Annex } from "./annexModel.ts";
import { type AppEntry, didNotClose } from "./gateModel.ts";
import { type RunBar, runBarDetail, runBarText } from "./runBarModel.ts";
import type { BottomBar } from "./tree/figures.ts";

export type DockState =
  // The stored measurement is being read.
  | { readonly _tag: "Reading" }
  // The first measurement goes; nothing to pick yet.
  | { readonly _tag: "Measuring" }
  | { readonly _tag: "Unmeasured" }
  // No run may start from the measurement shown (the annex says why).
  | { readonly _tag: "Refused"; readonly measuring: boolean; readonly picked: boolean }
  // What was measured could not be read.
  | { readonly _tag: "ItemsFailed"; readonly message: string }
  // The rows, what is picked, and Clean.
  | {
      readonly _tag: "Ready";
      readonly bar: BottomBar;
      readonly measuring: boolean;
      // Clean reads what the selection means and asks the preflight.
      readonly preparing: boolean;
    }
  // A run shown: going, paused, done or failed; emptying what it put in the Trash.
  | { readonly _tag: "Run"; readonly run: RunBar; readonly emptying?: boolean };

// What a button of the bar does.
export type BarAct =
  | { readonly _tag: "Clean" }
  | { readonly _tag: "Clear" }
  | { readonly _tag: "MeasureAgain" }
  | { readonly _tag: "RetryItems" }
  // Every app still in the way asked to close; the cleaning starts once none is.
  | { readonly _tag: "CloseApps" }
  // The apps still open leave this cleanup; the rest is cleaned.
  | { readonly _tag: "SkipApps" }
  // After closing apps from their rows: the cleaning starts.
  | { readonly _tag: "Go" }
  // Clean's asking ends: nothing closed is opened again, nothing is cleaned.
  | { readonly _tag: "Cancel" }
  // An option of the ask the annex shows.
  | { readonly _tag: "Option"; readonly option: AskOption }
  | { readonly _tag: "Pause" }
  | { readonly _tag: "Resume" }
  | { readonly _tag: "Stop" }
  | { readonly _tag: "MeasureNow" }
  | { readonly _tag: "Close" }
  // After a run: empty what it put in the Trash (asks to confirm first), and the confirm.
  | { readonly _tag: "EmptyTrash" }
  | { readonly _tag: "DeleteForGood" }
  | { readonly _tag: "KeepTrash" };

// `danger`: a primary that deletes for good.
export type BarLook = "contrast" | "danger" | "neutral" | "ghost";

export interface BarButton {
  readonly act: BarAct;
  readonly label: string;
  readonly look: BarLook;
  readonly enabled: boolean;
  readonly busy: boolean;
  // Shown as its icon alone (Pause and Stop while an ask needs the room).
  readonly iconOnly: boolean;
}

export interface Bar {
  readonly text: string;
  // A second line under it (a run's counts); null for none.
  readonly detail: string | null;
  readonly tone: "muted" | "strong" | "danger";
  // Said after the text, in danger: "· 2 for good".
  readonly warn: string | null;
  // A loader before the text: something acts.
  readonly spinner: boolean;
  // Before the primary, in this order.
  readonly secondary: ReadonlyArray<BarButton>;
  // The one primary action, the bar's last button; null when there is none (a run going).
  readonly primary: BarButton | null;
}

const button = (
  act: BarAct,
  label: string,
  look: BarLook,
  more: Partial<Pick<BarButton, "enabled" | "busy" | "iconOnly">> = {},
): BarButton => ({ act, label, look, enabled: true, busy: false, iconOnly: false, ...more });

const primary = (act: BarAct, label: string, more: Parameters<typeof button>[3] = {}) =>
  button(act, label, "contrast", more);

const BASE = { detail: null, tone: "muted", warn: null, spinner: false } as const;

const CLEAN_OFF = primary({ _tag: "Clean" }, "Clean", { enabled: false });

const waiting = (text: string): Bar => ({ ...BASE, text, secondary: [], primary: CLEAN_OFF });

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const listed = (names: ReadonlyArray<string>) =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

const ASKING = "Waiting for your answer";

const cancel = (enabled = true) => button({ _tag: "Cancel" }, "Cancel", "ghost", { enabled });

const isClosing = (entry: AppEntry) => entry.status === "Closing";

const namesOf = (entries: ReadonlyArray<AppEntry>) => entries.map((entry) => entry.app.name);

// Cancel recedes; the primary option is the bar's primary.
const lookOf = (option: AskOption): BarLook => (option.effect === "Cancel" ? "ghost" : "neutral");

// The apps to close, before a run: close them and clean, clean without them, or go once every one
// was closed from its row.
const appsBar = (annex: Extract<Annex, { _tag: "Apps" }>, hint: string): Bar => {
  const open = annex.apps.filter((entry) => entry.status !== "Closed");
  const failed = open.filter((entry) => didNotClose(entry.status));
  const all = human(annex.frees);
  const without = human(annex.freesWithout);
  const skip = (label: string, look: BarLook) => button({ _tag: "SkipApps" }, label, look);
  if (open.some((entry) => isClosing(entry))) {
    return {
      ...BASE,
      text: `Closing ${plural(open.filter((entry) => isClosing(entry)).length, "app")}…`,
      secondary: [cancel()],
      primary: primary({ _tag: "CloseApps" }, `Close ${plural(open.length, "app")} and clean`, {
        enabled: false,
        busy: true,
      }),
    };
  }
  if (open.length === 0) {
    return {
      ...BASE,
      text:
        annex.more > 0
          ? `Every app is closed · ${plural(annex.more, "more ask")}`
          : "Every app is closed",
      secondary: [cancel()],
      primary: primary({ _tag: "Go" }, `Clean · ${all}`),
    };
  }
  // Without the apps still open nothing would be cleaned: no Clean without them.
  const leave = annex.cleansWithout ? [skip(`Clean without them · ${without}`, "neutral")] : [];
  if (failed.length < open.length) {
    return {
      ...BASE,
      text: `${ASKING} · ${hint}`,
      secondary: [cancel(), ...leave],
      primary: primary(
        { _tag: "CloseApps" },
        `Close ${plural(open.length, "app")} and clean · ${all}`,
      ),
    };
  }
  if (!annex.cleansWithout) {
    return {
      ...BASE,
      text: `${listed(namesOf(failed))} did not close`,
      secondary: [cancel()],
      primary: primary({ _tag: "CloseApps" }, "Try again"),
    };
  }
  return {
    ...BASE,
    text: `${listed(namesOf(failed))} did not close`,
    secondary: [cancel(), button({ _tag: "CloseApps" }, "Try again", "neutral")],
    primary: { ...skip(`Clean without ${namesOf(failed).join(", ")} · ${without}`, "contrast") },
  };
};

// Any other ask: its primary option is the bar's primary, the others go before it.
const askButtons = (annex: Extract<Annex, { _tag: "Ask" | "Apps" }>) => {
  const entry = annex.entry;
  if (entry === null) return { secondary: [], primary: null };
  const working = entry.phase._tag === "Working";
  const options = entry.ask.options;
  const main = options.find((option) => option.primary === true);
  const others = options
    .filter((option) => option !== main)
    .map((option) =>
      button({ _tag: "Option", option }, option.label, lookOf(option), { enabled: !working }),
    );
  return {
    secondary: others,
    primary:
      main === undefined
        ? null
        : primary({ _tag: "Option", option: main }, main.label, {
            enabled: !working,
            busy: working,
          }),
  };
};

const readyBar = (state: Extract<DockState, { _tag: "Ready" }>, annex: Annex): Bar => {
  const { bar } = state;
  if (annex._tag === "Apps" && annex.rowClose) return appsBar(annex, bar.hint);
  if (annex._tag === "Ask" || annex._tag === "Apps") {
    const asked = askButtons(annex);
    // Clean's own asks can always be left: nothing was cleaned yet.
    const ask = annex.entry?.ask;
    const leave =
      ask !== undefined && ask.run === null && !ask.options.some((one) => one.effect === "Cancel")
        ? [cancel(annex.entry?.phase._tag !== "Working")]
        : [];
    return {
      ...BASE,
      text: `${ASKING} · ${bar.hint}`,
      secondary: [...leave, ...asked.secondary],
      primary: asked.primary,
    };
  }
  const busy = state.preparing;
  return {
    ...BASE,
    text: bar.hint,
    warn: bar.forGood > 0 ? `${bar.forGood} for good` : null,
    secondary: bar.picked ? [button({ _tag: "Clear" }, "Clear", "ghost", { enabled: !busy })] : [],
    primary: primary({ _tag: "Clean" }, bar.button, {
      enabled: bar.enabled && !busy && !state.measuring,
      busy,
    }),
  };
};

// The run's own controls; icons alone while an ask needs the room.
const runControls = (run: RunBar, compact: boolean): ReadonlyArray<BarButton> => {
  const control = (act: BarAct, label: string, more: Parameters<typeof button>[3] = {}) =>
    button(act, label, "neutral", { iconOnly: compact, ...more });
  if (run._tag === "Running")
    return [control({ _tag: "Pause" }, "Pause"), control({ _tag: "Stop" }, "Stop")];
  if (run._tag === "Paused")
    return [control({ _tag: "Resume" }, "Resume"), control({ _tag: "Stop" }, "Stop")];
  if (run._tag === "Acting") {
    const first = run.control === "Resume" ? "Resume" : "Pause";
    return [
      control({ _tag: first }, first, { enabled: false, busy: run.control === first }),
      control({ _tag: "Stop" }, "Stop", { enabled: false, busy: run.control === "Stop" }),
    ];
  }
  return [];
};

const runBar = (run: RunBar, annex: Annex, emptying: boolean): Bar => {
  const shown = {
    ...BASE,
    text: runBarText(run),
    detail: runBarDetail(run),
    tone: run._tag === "Failed" ? ("danger" as const) : ("strong" as const),
    spinner: run._tag === "Starting" || run._tag === "Running" || run._tag === "Acting",
  };
  if (annex._tag === "Ask" || annex._tag === "Apps") {
    const asked = askButtons(annex);
    return {
      ...shown,
      secondary: [...asked.secondary, ...runControls(run, true)],
      primary: asked.primary,
    };
  }
  if (run._tag === "Done" && annex._tag === "EmptyTrash") {
    return {
      ...shown,
      secondary: [button({ _tag: "KeepTrash" }, "Cancel", "ghost", { enabled: !emptying })],
      primary: button({ _tag: "DeleteForGood" }, "Delete for good", "danger", {
        enabled: !emptying,
        busy: emptying,
      }),
    };
  }
  if (run._tag === "Done" && run.trash !== null) {
    return {
      ...shown,
      secondary: [
        button({ _tag: "MeasureNow" }, "Measure now", "neutral"),
        button({ _tag: "Close" }, "Close", "neutral"),
      ],
      primary: primary({ _tag: "EmptyTrash" }, run.trash.button),
    };
  }
  if (run._tag === "Done") {
    return {
      ...shown,
      secondary: [button({ _tag: "MeasureNow" }, "Measure now", "neutral")],
      primary: primary({ _tag: "Close" }, "Close"),
    };
  }
  if (run._tag === "Failed")
    return { ...shown, secondary: [], primary: primary({ _tag: "Close" }, "Close") };
  return { ...shown, secondary: runControls(run, false), primary: null };
};

export const refusedText = "No cleanup can start from this measurement";

const WAITING: Record<"Reading" | "Measuring" | "Unmeasured", string> = {
  Reading: "Reading the stored measurement…",
  Measuring: "Measuring · rows fill in as each driver finishes",
  Unmeasured: "Measure to see what can be cleaned",
};

export const barOf = (state: DockState, annex: Annex): Bar => {
  if (state._tag === "Run") return runBar(state.run, annex, state.emptying === true);
  if (state._tag === "Ready") return readyBar(state, annex);
  if (state._tag === "Refused") {
    return {
      ...BASE,
      text: refusedText,
      tone: "danger",
      secondary: state.picked ? [button({ _tag: "Clear" }, "Clear", "ghost")] : [],
      primary: primary({ _tag: "MeasureAgain" }, "Measure again", { enabled: !state.measuring }),
    };
  }
  if (state._tag === "ItemsFailed") {
    return {
      ...BASE,
      text: `What was measured could not be read: ${state.message}`,
      tone: "danger",
      secondary: [],
      primary: primary({ _tag: "RetryItems" }, "Try again"),
    };
  }
  return waiting(WAITING[state._tag]);
};
