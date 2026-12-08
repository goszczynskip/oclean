// Laws: tests/oracles/stops.oracle.test.ts (L1, L9)
import { Effect } from "effect";
import type { MeasuredOwnerActs } from "../domain/measuredActs.ts";
import type { MeasureSnapshotId } from "../domain/primitives.ts";
import { type Chooseable, named, resolveSelection, type Selection } from "../engine/selection.ts";
import { measuredStopAction } from "../engine/stops.ts";
import { Refused } from "../errors.ts";
import { Store } from "../store/Store.ts";

const chooseable = (owner: MeasuredOwnerActs): Chooseable => ({
  key: owner.key,
  driver: owner.driver,
  actions: owner.actions.map((action) => measuredStopAction(action)),
  nodes: owner.nodes,
});

export const selectedActions = (snapshot: MeasureSnapshotId, selection: Selection) =>
  Effect.gen(function* () {
    const owners = yield* (yield* Store).measuredOwnerActs(snapshot, named(selection));
    const resolved = resolveSelection(
      selection,
      owners.map((owner) => chooseable(owner)),
    );
    if (resolved._tag === "Refused") {
      return yield* new Refused({ message: `measurement ${snapshot}: ${resolved.reason}` });
    }
    return resolved.ids;
  });
