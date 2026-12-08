// The selection oracle's laws of the owner's decisions of 2026-12-05 on the
// panel's controls: a way its driver withholds is shown greyed with the
// server's reason (W3), and a category's depth for all its owners (P1, P3;
// P2, what picking one does, is the model's step: panelModel.ts).
import { differs } from "@tanstack/oracles";
import {
  type ModelOwner,
  presetLit,
  presetsOf,
  type ServerStop,
  type State,
} from "./panelModel.ts";
import type { SpecOwner } from "./owners.ts";

interface Presets {
  readonly positions: ReadonlyArray<readonly [string, string]>;
  readonly lit: string | null;
}

export const categoryDepths = (
  owners: ReadonlyMap<string, ModelOwner>,
  state: State,
  shown: ReadonlyArray<Presets>,
  specs: ReadonlyArray<SpecOwner>,
) => {
  const list = [...owners.values()];
  const byCategory = [...new Set(specs.map((one) => one.category))].map((category) =>
    list.filter((one) => one.spec.category === category),
  );
  return (
    differs(
      "state",
      "P1 a category's depths are None, then each stop one of its owners has that takes something, in depth order, called as its owners call it",
      shown.map((one) => one.positions),
      byCategory.map((mine) => presetsOf(mine)),
    ) ??
    differs(
      "state",
      "P3 a category's depth is lit when picking it would change nothing, else it reads mixed",
      shown.map((one) => one.lit),
      byCategory.map((mine) => presetLit(mine, state)),
    )
  );
};

// An owner as the panel shows it: its server stops and their words, which
// of its segments cannot be picked, and what its "?" says.
interface Shown {
  readonly standalone: boolean;
  readonly stops: ReadonlyArray<ServerStop>;
  readonly words: ReadonlyArray<readonly [string, boolean]>;
  readonly disabled: ReadonlyArray<boolean>;
  readonly tip: ReadonlyArray<readonly [string, string]>;
}

const UNAVAILABLE = "Unavailable: ";

export const showsWhatIsWithheld = (described: ReadonlyArray<Shown>) =>
  differs(
    "owners",
    "W3 a way its driver withholds is shown: its segment greyed, its owner's \"?\" naming it with the server's reason",
    described.map((one) => ({
      disabled: one.disabled,
      named: one.tip.filter(([, value]) => value.startsWith(UNAVAILABLE)),
    })),
    described.map((one) => ({
      disabled: one.standalone ? [] : one.stops.map((stop) => stop.blocked !== null),
      named: one.standalone
        ? []
        : one.stops.flatMap((stop, at) =>
            stop.blocked === null
              ? []
              : [[one.words[at]?.[0] ?? "", `${UNAVAILABLE}${stop.blocked}`]],
          ),
    })),
  );
