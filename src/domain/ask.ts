// Never stored: derived from a run's steps (workflows/askDerive.ts). The run does not stop for an
// ask: those steps wait, the others go on.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";

export const AskKind = Schema.Literals(["Blocker", "Confirm", "Choice"]);
export type AskKind = typeof AskKind.Type;

// What answering with an option does to the ask's steps.
// - Resolve: deal with the blocker, then try them again;
// - Retry: try them again (the owner dealt with it themselves);
// - Skip: they leave the run (a later run proposes them again);
// - Confirm: decide them for the Trash with what was asked (for a Choice,
//   the option's step; the other leaves the run);
// - Cancel: they leave the run as aborted.
export const AskEffect = Schema.Literals(["Resolve", "Skip", "Confirm", "Retry", "Cancel"]);
export type AskEffect = typeof AskEffect.Type;

export const AskOption = Schema.Struct({
  id: Schema.String,
  // "Quit Xcode", "Skip these", "Remove them".
  label: Schema.String,
  effect: AskEffect,
  primary: Schema.Boolean,
});
export type AskOption = typeof AskOption.Type;

// One app an apps ask names: what the panel lists (its icon, its name, what closing it does in a few
// words where that matters).
export const AskApp = Schema.Struct({
  bundleId: Schema.String,
  name: Schema.String,
  // Where it runs from, for its icon; null when not known.
  bundle: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
});
export type AskApp = typeof AskApp.Type;

export const Ask = Schema.Struct({
  // `blocker:<driver>:<blocker id>`, `confirm:<driver>:<need>`,
  // `choice:<driver>:<step>`: the same question keeps its id while it waits.
  id: Schema.String,
  // The run's ref; null before the run starts (the preflight).
  run: Schema.NullOr(Schema.String),
  driver: Schema.String,
  driverLabel: Schema.String,
  kind: AskKind,
  // "Xcode is running".
  title: Schema.String,
  detail: Schema.String,
  // The run's steps (refs) it holds; before the run, the chosen actions' ids.
  steps: Schema.Array(Schema.String),
  options: Schema.Array(AskOption),
  // The apps to close, for the one ask of every app (`blocker:apps:…`); absent for any other.
  apps: Schema.optionalKey(Schema.Array(AskApp)),
});
export type Ask = typeof Ask.Type;

// How asking one app to close went (workflows/prepare.ts), for the panel's row of it.
export const AppOutcome = Schema.Literals([
  "Closed",
  // It shows a dialog: the owner answers it there.
  "Asking",
  "StillRunning",
  // macOS did not let the cleanup ask it (Automation).
  "NotPermitted",
  "Refused",
]);
export type AppOutcome = typeof AppOutcome.Type;

export const AppClosed = Schema.Struct({
  bundleId: Schema.String,
  outcome: AppOutcome,
  // What happened, and what the owner can do when it did not close.
  message: Schema.String,
});
export type AppClosed = typeof AppClosed.Type;

export type AskId =
  | { readonly _tag: "Blocker"; readonly driver: string; readonly blocker: string }
  | { readonly _tag: "Confirm"; readonly driver: string; readonly need: string }
  | { readonly _tag: "Choice"; readonly driver: string; readonly step: string };

export const askIdOf = (id: AskId): string => {
  if (id._tag === "Blocker") return `blocker:${id.driver}:${id.blocker}`;
  if (id._tag === "Confirm") return `confirm:${id.driver}:${id.need}`;
  return `choice:${id.driver}:${id.step}`;
};

// What an ask's id names; null for one that names nothing.
export const parseAskId = (id: string): AskId | null => {
  const [kind, driver, ...rest] = id.split(":");
  const tail = rest.join(":");
  if (driver === undefined || driver === "" || tail === "") return null;
  if (kind === "blocker") return { _tag: "Blocker", driver, blocker: tail };
  if (kind === "confirm") return { _tag: "Confirm", driver, need: tail };
  if (kind === "choice") return { _tag: "Choice", driver, step: tail };
  return null;
};

export const option = (
  id: string,
  label: string,
  effect: AskEffect,
  primary = false,
): AskOption => ({ id, label, effect, primary });
