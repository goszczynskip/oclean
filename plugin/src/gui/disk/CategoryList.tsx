// Every row is there from the start and keeps its place whatever goes on.
import { For, type JSX, Match, Show, Switch } from "solid-js";
import type { MeasureItem, MeasureView, StepCategory } from "../../rpc.ts";
import { Dot } from "../ui/Bits.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { FigureWord } from "../ui/Figure.tsx";
import { Button } from "../ui/host.tsx";
import { failureOf, isPending, type Load } from "../load.ts";
import { ControlPlaceholder, FigurePlaceholder, Placeholder, Spinner } from "../ui/Placeholder.tsx";
import { InfoTip } from "../ui/InfoTip.tsx";
import { Row, Tree, TreeItem } from "../ui/Row.tsx";
import { type ActivityInput, activityOf, activityTip, animates } from "./activityModel.ts";
import type { HoverLink } from "./Header.tsx";
import {
  categoryOf,
  type ListRow,
  listRows,
  PURGEABLE,
  type RowKey,
  rowRight,
  rowSub,
} from "./listModel.ts";
import { categoryAtLeast, categoryCould, categorySelected } from "./tree/figures.ts";
import { OfFigure, RunFigureView } from "./tree/Figure.tsx";
import { runFigureIn } from "./tree/runFigures.ts";
import { applyPreset, presetOf, presetsOf } from "./tree/presets.ts";
import { categoryState, toggleCategory } from "./tree/ticks.ts";
import { Segmented } from "../ui/Segmented.tsx";
import type { TreeCtx } from "./tree/treeCtx.ts";
import { KeptGroup } from "./tree/KeptGroup.tsx";
import { TreeRow } from "./tree/TreeRow.tsx";
import type { CategoryTree } from "./tree/types.ts";

interface ListProps {
  readonly view: MeasureView | null;
  readonly activity: ActivityInput;
  readonly hover: HoverLink;
  readonly trees: ReadonlyMap<StepCategory, CategoryTree>;
  // The stored measurement is not read yet (or every read failed).
  readonly pending: boolean;
  // The shown measurement's items.
  readonly items: Load<ReadonlyArray<MeasureItem>>;
  readonly onRetry: () => void;
  readonly ctx: TreeCtx;
  readonly open: ReadonlySet<RowKey>;
  readonly onExpand: (key: RowKey) => void;
}

interface EntryProps {
  readonly row: ListRow;
  readonly tree: CategoryTree | undefined;
  readonly list: ListProps;
}

const TreeFigure = (props: { tree: CategoryTree; ctx: TreeCtx }) => (
  <Show
    when={props.ctx.run}
    fallback={
      <OfFigure
        selected={categorySelected(props.ctx.pick, props.tree)}
        total={categoryCould(props.tree)}
        atLeast={categoryAtLeast(props.ctx.pick, props.tree)}
        sub={categorySelected(props.ctx.pick, props.tree) > 0 ? "selected" : undefined}
      />
    }
  >
    {(steps) => (
      <RunFigureView
        figure={runFigureIn(steps(), props.tree.roots)}
        could={categoryCould(props.tree)}
        small={false}
      />
    )}
  </Show>
);

const WHY: Partial<Record<ReturnType<typeof rowRight>["_tag"], readonly [string, string]>> = {
  Purgeable: ["info", "macOS frees on its own"],
  Never: ["—", "never cleaned"],
  Nothing: ["—", "nothing to free"],
  Unavailable: ["—", "could not be measured"],
};

// The row's items are still to be read: its figure is not known.
const awaitsItems = (props: EntryProps) =>
  props.list.view !== null &&
  props.tree === undefined &&
  !props.row.muted &&
  props.row.key !== PURGEABLE &&
  isPending(props.list.items);

const itemsFailed = (props: EntryProps) =>
  props.tree === undefined && !props.row.muted && props.list.items._tag === "Failed";

const Right = (props: EntryProps) => {
  const right = () => rowRight(props.row, props.tree, props.list.view !== null);
  const why = () => WHY[right()._tag];
  return (
    <Switch fallback={<FigureWord small={false}>—</FigureWord>}>
      <Match when={props.list.pending || awaitsItems(props)}>
        <FigurePlaceholder />
      </Match>
      <Match when={itemsFailed(props)}>
        <FigureWord
          small={false}
          sub="could not be read"
          title={failureOf(props.list.items) ?? undefined}
        >
          —
        </FigureWord>
      </Match>
      <Match when={why()}>
        {(shown) => (
          <FigureWord small={false} sub={shown()[1]}>
            {shown()[0]}
          </FigureWord>
        )}
      </Match>
      <Match when={props.tree !== undefined && right()._tag === "Tree" && props.tree}>
        {(tree) => <TreeFigure tree={tree()} ctx={props.list.ctx} />}
      </Match>
    </Switch>
  );
};

const Expansion = (props: EntryProps) => (
  <div class="mc-expansion">
    <span class="mc-note mc-small mc-muted mc-wrap">{props.row.explained}</span>
    <Switch>
      <Match when={props.list.pending}>
        <div class="mc-note mc-line mc-small mc-muted">
          <Spinner /> Reading the stored measurement…
        </div>
      </Match>
      <Match when={props.list.view === null && props.row.key !== PURGEABLE}>
        <span class="mc-note mc-small mc-faint">Not measured yet.</span>
      </Match>
      <Match when={awaitsItems(props)}>
        <div class="mc-note mc-line mc-small mc-muted">
          <Spinner /> Reading what was measured…
        </div>
      </Match>
      <Match when={itemsFailed(props)}>
        <div class="mc-note mc-line mc-small">
          <span class="mc-danger mc-wrap">
            What was measured could not be read: {failureOf(props.list.items)}
          </span>
          <Button size="small" variant="ghost" onClick={() => props.list.onRetry()}>
            Try again
          </Button>
        </div>
      </Match>
      <Match when={props.tree}>
        {(tree) => (
          <Tree roots label={props.row.label}>
            <For each={tree().roots}>
              {(root) => <TreeRow node={root} root={root} ctx={props.list.ctx} />}
            </For>
            <KeptGroup tree={tree()} ctx={props.list.ctx} />
          </Tree>
        )}
      </Match>
    </Switch>
  </div>
);

// Ticks every owner at its stop; disabled until the items are read.
const CategoryCheck = (props: EntryProps) => {
  const checkable = () => {
    const right = rowRight(props.row, props.tree, props.list.view !== null);
    return right._tag === "Tree" ? right.tree : undefined;
  };
  const waiting = () =>
    (props.list.pending || awaitsItems(props)) && !props.row.muted && props.row.key !== PURGEABLE;
  return (
    <Show
      when={checkable()}
      fallback={
        <Show when={waiting()}>
          <Checkbox tick="none" label={`Include ${props.row.label}`} disabled onChange={() => {}} />
        </Show>
      }
    >
      {(shown) => (
        <Checkbox
          tick={categoryState(props.list.ctx.pick, shown())}
          label={`Include ${props.row.label} in this cleanup`}
          disabled={props.list.ctx.frozen}
          onChange={() => props.list.ctx.onPick(toggleCategory(props.list.ctx.pick, shown()))}
        />
      )}
    </Show>
  );
};

// Every owner at one depth at once (tree/presets.ts); mixed until they agree.
const CategoryDepth = (props: EntryProps) => {
  const tree = () => {
    const right = rowRight(props.row, props.tree, props.list.view !== null);
    return right._tag === "Tree" ? right.tree : undefined;
  };
  const waiting = () =>
    (props.list.pending || awaitsItems(props)) && !props.row.muted && props.row.key !== PURGEABLE;
  return (
    <Show
      when={tree()}
      fallback={
        <Show when={waiting()}>
          <ControlPlaceholder />
        </Show>
      }
    >
      {(shown) => {
        const lit = () => presetOf(props.list.ctx.pick, shown());
        return (
          <Segmented
            label={`How deep to clean all of ${props.row.label}`}
            title={lit() === null ? "Items differ · pick a depth for all" : undefined}
            options={presetsOf(shown()).map((preset) => ({
              value: preset.id,
              label: preset.label,
              whole: preset.id === "Whole",
            }))}
            value={lit()}
            disabled={props.list.ctx.frozen}
            onChange={(position) =>
              props.list.ctx.onPick(applyPreset(props.list.ctx.pick, shown(), position))
            }
          />
        );
      }}
    </Show>
  );
};

// The row's dot: its colour, pulsing while it is measured or cleaned.
const RowDot = (props: { row: ListRow; list: ListProps }) => {
  const activity = () => {
    const shown = categoryOf(props.row.key);
    return shown === null ? null : activityOf(shown, props.list.activity);
  };
  const pulsing = () => {
    const shown = activity();
    return shown !== null && animates(shown);
  };
  const tip = () => {
    const shown = activity();
    return shown === null ? null : activityTip(shown);
  };
  return <Dot category={props.row.key} muted={props.row.muted} active={pulsing()} title={tip()} />;
};

const Entry = (props: { row: ListRow; list: ListProps }) => {
  const tree = () => {
    const shown = categoryOf(props.row.key);
    return shown === null ? undefined : props.list.trees.get(shown);
  };
  const open = () => props.list.open.has(props.row.key);
  const expand = () => props.list.onExpand(props.row.key);
  const marks = (): JSX.Element =>
    props.row.key === PURGEABLE ? <InfoTip rows={[["What it is", props.row.explained]]} /> : null;
  return (
    <TreeItem onHover={(on) => props.list.hover.onHover(on ? props.row.key : null)}>
      <Row
        tall
        hot={props.list.hover.hovered === props.row.key}
        tone={props.row.muted ? "muted" : undefined}
        chevron={{ open: open(), label: `Show ${props.row.label}`, onToggle: expand }}
        check={<CategoryCheck row={props.row} tree={tree()} list={props.list} />}
        icon={<RowDot row={props.row} list={props.list} />}
        title={<span class="mc-label">{props.row.label}</span>}
        onTitle={expand}
        marks={marks()}
        sub={
          props.list.pending ? (
            <Placeholder width="word" />
          ) : (
            rowSub(props.row, tree(), props.list.view !== null)
          )
        }
        control={<CategoryDepth row={props.row} tree={tree()} list={props.list} />}
        reserveControl
        figure={<Right row={props.row} tree={tree()} list={props.list} />}
      />
      <Show when={open()}>
        <Expansion row={props.row} tree={tree()} list={props.list} />
      </Show>
    </TreeItem>
  );
};

export const CategoryList = (props: ListProps) => (
  <div>
    <Row
      head
      reserveControl
      title="Category"
      figure={props.ctx.run === null ? "Selected · could free" : "Freed"}
    />
    <Tree roots label="Categories">
      <For each={listRows(props.view)}>{(row) => <Entry row={row} list={props} />}</For>
    </Tree>
  </div>
);
