// Runs as picked (`apply --from-measure`): nothing surveyed again, no preview.
// Laws: tests/oracles/selection.oracle.test.ts (L1, L3: listed by owner), tests/oracles/machine.oracle.test.ts (M2)
import type { StepCategory } from "../../rpc.ts";
import { human } from "../words.ts";

export interface ChosenAction {
  readonly id: string;
  // The item and what is done to it ("Slack: Clear caches").
  readonly label: string;
  readonly category: StepCategory;
  readonly frees: number;
  // False: `frees` is the least it frees (only its tool knows).
  readonly known: boolean;
  // It removes something for good: it runs only confirmed.
  readonly destructive: boolean;
}

export interface ConfirmSection {
  // What removes something for good, listed for the owner to confirm.
  readonly destructive: ReadonlyArray<ChosenAction>;
  readonly safe: ReadonlyArray<ChosenAction>;
  // What the destructive ones free, in words.
  readonly size: string;
}

export const confirmSectionOf = (chosen: ReadonlyArray<ChosenAction>): ConfirmSection => {
  const destructive = chosen.filter((action) => action.destructive);
  return {
    destructive,
    safe: chosen.filter((action) => !action.destructive),
    size: human(destructive.reduce((sum, action) => sum + action.frees, 0)),
  };
};

export interface CleanRequest {
  readonly select: ReadonlyArray<string>;
  readonly confirmDestructive: ReadonlyArray<string>;
  // Confirming covers a worktree's uncommitted changes among them.
  readonly discardChanges: boolean;
}

// What Clean asks for: everything with "I confirm", else the safe ones only.
// An unconfirmed Destructive action is never sent.
export const requestOf = (
  chosen: ReadonlyArray<ChosenAction>,
  confirmed: boolean,
): CleanRequest => {
  const { destructive, safe } = confirmSectionOf(chosen);
  const going = confirmed ? [...safe, ...destructive] : safe;
  const confirm = confirmed ? destructive.map((action) => action.id) : [];
  return {
    select: going.map((action) => action.id),
    confirmDestructive: confirm,
    discardChanges: confirm.length > 0,
  };
};
