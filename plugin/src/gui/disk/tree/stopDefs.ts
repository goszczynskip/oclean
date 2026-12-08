// The panel makes no stop of its own (src/engine/stops.ts is the one definition).
// Laws: tests/oracles/selection.oracle.test.ts (L1, L6: the server's stops in its words, L7)
import type { Stop } from "../contract.ts";
import type { Leaf, StopDef } from "./types.ts";

export const stopDefsOf = (
  stops: ReadonlyArray<Stop>,
  leaves: ReadonlyArray<Leaf>,
): ReadonlyArray<StopDef> => {
  const known = new Set(leaves.map((leaf) => leaf.id));
  return stops.map((stop) => ({
    id: stop.id,
    label: stop.label,
    actions: new Set(stop.actions.filter((id) => known.has(id))),
    whole: stop.whole,
    destructive: stop.destructive,
    frees: stop.frees,
    complete: stop.freesComplete,
    blocked: stop.blocked,
  }));
};
