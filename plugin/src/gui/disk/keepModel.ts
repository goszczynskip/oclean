// How the panel shows an owner kept: as the server read it with the items (engine/kept.ts), with
// what the owner did here since (Ignore, Stop keeping), so the Kept group changes at once and agrees
// with the next read. Nothing here decides what is kept: an Ignore not answered yet says so.
import type { ItemKept, MeasureItem } from "../../rpc.ts";

export interface KeptHere {
  readonly key: string;
  readonly label: string;
}

export interface Toast {
  readonly key: string;
  readonly label: string;
  readonly text: string;
  // Epoch ms after which it goes by itself.
  readonly until: number;
}

export interface KeepState {
  // Ignored here: why the server says it is kept, null until it answered.
  readonly added: ReadonlyMap<string, string | null>;
  // Stopped keeping here.
  readonly removed: ReadonlySet<string>;
  readonly toast: Toast | null;
}

export const NO_KEEPS: KeepState = { added: new Map(), removed: new Set(), toast: null };

export const TOAST_MS = 8000;

// The lock's words while config.json is written.
export const SAVING = "being added to its keep list in config.json…";

export const keep = (state: KeepState, owner: KeptHere, now: number): KeepState => ({
  added: new Map([...state.added, [owner.key, null]]),
  removed: new Set([...state.removed].filter((key) => key !== owner.key)),
  toast: {
    key: owner.key,
    label: owner.label,
    text: `${owner.label} is kept: never removed, here or by the daily run. It is under Kept, at the end of its category.`,
    until: now + TOAST_MS,
  },
});

// The server kept it, and says why.
export const keptAs = (state: KeepState, key: string, reason: string): KeepState =>
  state.added.has(key) ? { ...state, added: new Map([...state.added, [key, reason]]) } : state;

export const unkeep = (state: KeepState, key: string): KeepState => ({
  added: new Map([...state.added].filter(([one]) => one !== key)),
  removed: new Set([...state.removed, key]),
  toast: state.toast?.key === key ? null : state.toast,
});

// An Ignore the server refused: as before it.
export const forget = (state: KeepState, key: string): KeepState => ({
  added: new Map([...state.added].filter(([one]) => one !== key)),
  removed: new Set([...state.removed].filter((one) => one !== key)),
  toast: state.toast?.key === key ? null : state.toast,
});

export const dismiss = (state: KeepState): KeepState => ({ ...state, toast: null });

export const expire = (state: KeepState, now: number): KeepState =>
  state.toast !== null && now >= state.toast.until ? dismiss(state) : state;

// How the item is kept now; null when it is not.
export const keptNow = (state: KeepState, item: MeasureItem): ItemKept | null => {
  if (state.removed.has(item.key)) return null;
  if (state.added.has(item.key)) {
    return { by: "Config", reason: state.added.get(item.key) ?? SAVING, listed: true };
  }
  return item.kept;
};
