// A measurement as it stands after the runs that acted since it was taken (owner report
// 2026-12-05: after run 1 the panel still showed what it had removed). Nothing is measured again:
// what a done step took is taken out of what the measurement shows, by the measurement's own
// figures, so every row adds up as before. An owner removed whole goes; a node removed whole goes
// with what is under it; any other action that went frees its bytes from its owner and category.
// Laws: tests/settled.test.ts (D1, D2)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import type { CategoryView, MeasureView } from "./measure.ts";
import type { StoredItems } from "./measureItem.ts";
import { Bytes, NonNegativeInt } from "./primitives.ts";
import { StepCategory } from "./step.ts";

// A measured action a done step took, as the measurement had it.
export const DoneAction = Schema.Struct({
  // `driver/key`, as items are keyed.
  owner: Schema.String,
  action: Schema.String,
  category: StepCategory,
  // What the measurement said it frees; 0 when only its tool knew.
  frees: NonNegativeInt,
  // It removed its owner whole (an uninstall, a repository's removal).
  removesOwner: Schema.Boolean,
  // The node it removed whole; null for none.
  wholeNode: Schema.NullOr(Schema.String),
});
export type DoneAction = typeof DoneAction.Type;

const less = (bytes: number, by: number) => Bytes.make(Math.max(0, bytes - by));

// A row (an item, a category) less what was done in it.
const lessBy = <A extends { readonly bytes: Bytes; readonly reclaimableBytes: Bytes }>(
  row: A,
  by: number,
): A =>
  by === 0
    ? row
    : Object.assign({}, row, {
        bytes: less(row.bytes, by),
        reclaimableBytes: less(row.reclaimableBytes, by),
      });

const sumBy = (done: ReadonlyArray<DoneAction>, pick: (one: DoneAction) => string) => {
  const sums = new Map<string, number>();
  for (const one of done) sums.set(pick(one), (sums.get(pick(one)) ?? 0) + one.frees);
  return sums;
};

type Node = StoredItems["nodes"][number];

// The nodes removed whole, with every node under them.
const goneNodes = (nodes: ReadonlyArray<Node>, done: ReadonlyArray<DoneAction>) => {
  const gone = new Set(
    done.flatMap((one) => (one.wholeNode === null ? [] : [`${one.owner}|${one.wholeNode}`])),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const node of nodes) {
      const parent = node.parent?._tag === "Node" ? `${node.owner}|${node.parent.id}` : null;
      const key = `${node.owner}|${node.id}`;
      if (parent !== null && gone.has(parent) && !gone.has(key)) {
        gone.add(key);
        grew = true;
      }
    }
  }
  return gone;
};

type Action = StoredItems["actions"][number];

// An owner's whole removal frees what its owner holds: less, by what was done in it.
const lessFrees = (action: Action, by: number, removesOwner: (action: Action) => boolean) =>
  by === 0 || action.frees === null || !removesOwner(action)
    ? action
    : Object.assign({}, action, { frees: less(action.frees, by) });

// A category's items as they stand after what was done; `removesOwner` says which of the actions
// left removes its owner whole (its driver's rules).
export const settledItems = (
  stored: StoredItems,
  done: ReadonlyArray<DoneAction>,
  removesOwner: (action: Action) => boolean = () => false,
): StoredItems => {
  if (done.length === 0) return stored;
  const removed = new Set(done.filter((one) => one.removesOwner).map((one) => one.owner));
  const taken = new Set(done.map((one) => one.action));
  const freed = sumBy(done, (one) => one.owner);
  const gone = goneNodes(stored.nodes, done);
  const nodeGone = (owner: string, node: string | null) =>
    node !== null && gone.has(`${owner}|${node}`);
  return {
    ...stored,
    items: stored.items
      .filter((item) => !removed.has(item.key))
      .map((item) => lessBy(item, freed.get(item.key) ?? 0)),
    claims: stored.claims.filter(
      (claim) => !removed.has(claim.owner) && !nodeGone(claim.owner, claim.node),
    ),
    actions: stored.actions
      .filter(
        (action) =>
          !removed.has(action.owner) &&
          !taken.has(action.id) &&
          !nodeGone(action.owner, action.node?.id ?? null),
      )
      .map((action) => lessFrees(action, freed.get(action.owner) ?? 0, removesOwner)),
    nodes: stored.nodes.filter(
      (node) => !removed.has(node.owner) && !gone.has(`${node.owner}|${node.id}`),
    ),
  };
};

// The measurement's figures after what was done: each category, and the totals, less what its
// done actions freed.
export const settledView = (view: MeasureView, done: ReadonlyArray<DoneAction>): MeasureView => {
  if (done.length === 0) return { ...view, taken: NonNegativeInt.make(0) };
  const freed = sumBy(done, (one) => one.category);
  const categories = view.categories.map((category): CategoryView =>
    lessBy(category, freed.get(category.category) ?? 0),
  );
  const total = (pick: (one: CategoryView) => number) =>
    Bytes.make(categories.reduce((sum, one) => sum + pick(one), 0));
  return {
    ...view,
    categories,
    measuredBytes: total((one) => one.bytes),
    reclaimableBytes: total((one) => one.reclaimableBytes),
    taken: NonNegativeInt.make(done.length),
  };
};
