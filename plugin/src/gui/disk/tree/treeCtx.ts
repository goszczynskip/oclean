import type { Pick } from "./pick.ts";
import type { RunSteps } from "./runFigures.ts";
import type { Group } from "./types.ts";

export interface TreeCtx {
  readonly pick: Pick;
  readonly onPick: (pick: Pick) => void;
  // Measuring, asking or cleaning: nothing changes.
  readonly frozen: boolean;
  // The rows of a Kept group: nothing of them can be picked (their buttons still work).
  readonly locked: boolean;
  // The cleaning shown, by action; null without one.
  readonly run: RunSteps | null;
  readonly iconOf: (bundle: string | null) => string;
  readonly onIgnore: (owner: Group) => void;
  readonly onUnkeep: (owner: Group) => void;
  // Rows clicked open or closed, by id.
  readonly toggled: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
}

// The same, for the rows of a Kept group.
export const lockedCtx = (ctx: TreeCtx): TreeCtx => ({
  get pick() {
    return ctx.pick;
  },
  onPick: ctx.onPick,
  get frozen() {
    return ctx.frozen;
  },
  locked: true,
  get run() {
    return ctx.run;
  },
  iconOf: ctx.iconOf,
  onIgnore: ctx.onIgnore,
  onUnkeep: ctx.onUnkeep,
  get toggled() {
    return ctx.toggled;
  },
  onToggle: ctx.onToggle,
});

// Owners open when clicked; layers and worktrees are open until clicked.
export const isOpen = (ctx: TreeCtx, group: Group) =>
  group.role === "Owner" ? ctx.toggled.has(group.id) : !ctx.toggled.has(group.id);
