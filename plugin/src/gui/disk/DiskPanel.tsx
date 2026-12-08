// It shows the stored measurement and never measures, plans or runs by itself.
// Laws: tests/oracles/selection.oracle.test.ts (L1–L5, L7, L8)
import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import { usePanel, usePlugin } from "@opencode/plugin/gui";
import type { MeasureItem, MeasureView } from "../../rpc.ts";
import type { Load } from "../load.ts";
import { rpcOf } from "../appsState.ts";
import { Card } from "../ui/Bits.tsx";
import { Button } from "../ui/host.tsx";
import type { Definition } from "../definition.ts";
import type { Measure } from "../measureState.ts";
import type { StatusFeed } from "../statusFeed.ts";
import { type ActivityInput, cleanActivities, measuringKeys } from "./activityModel.ts";
import { Dock } from "./Dock.tsx";
import { CategoryList } from "./CategoryList.tsx";
import { toggleOpen } from "./expandModel.ts";
import { runOf } from "./flowModel.ts";
import { createFlow } from "./flowState.ts";
import { Header, type HoverLink } from "./Header.tsx";
import { createIcons } from "./iconState.ts";
import { createKeeps } from "./keepState.ts";
import { createItems, createTrees } from "./itemsState.ts";
import type { RowKey } from "./listModel.ts";
import { Decisions, SkippedDrivers } from "./Survey.tsx";
import { selectedByCategory } from "./tree/figures.ts";
import { EMPTY_PICK, type Pick } from "./tree/pick.ts";
import { stepsByAction } from "./tree/runFigures.ts";
import { dropLeaves } from "./tree/ticks.ts";
import type { TreeCtx } from "./tree/treeCtx.ts";
import { leavesOf } from "./tree/types.ts";

const NoConfig = () => {
  const ctx = usePlugin<Definition>();
  return (
    <Card>
      <span class="mc-small mc-wrap">
        There is no config yet: choose the folders Mac cleanup looks at first.
      </span>
      <div class="mc-line">
        <Button size="small" icon="sliders" onClick={() => ctx.layout.settings("mac-cleanup")}>
          Open settings
        </Button>
      </div>
    </Card>
  );
};

const createHover = (): HoverLink => {
  const [hovered, setHovered] = createSignal<RowKey | null>(null);
  return {
    get hovered() {
      return hovered();
    },
    onHover: setHovered,
  };
};

// What the panel knows of the measurement: its items, trees, what is kept, icons.
const createModel = (measure: Measure) => {
  const ctx = usePlugin<Definition>();
  const view = (): MeasureView | null =>
    measure.screen() === "Measured" ? (measure.view() ?? null) : null;
  const items = createItems(rpcOf(ctx.client), view);
  const keeps = createKeeps({
    client: ctx.client,
    failed: (title, description) => ctx.toast.show({ title, description, variant: "error" }),
  });
  const trees = createTrees(view, items, keeps.keptOf);
  // The trees are the shown measurement's.
  const fresh = () => items.fresh();
  // Every category's tree once all are read for the measurement shown; null
  // until then.
  const treeList = createMemo(() => (fresh() ? [...trees().values()] : null));
  const rowsItems = (): Load<ReadonlyArray<MeasureItem>> => items.load();
  return {
    view,
    items,
    rowsItems,
    keeps,
    trees,
    fresh,
    treeList,
    icons: createIcons(ctx.client),
  };
};

export type Model = ReturnType<typeof createModel>;

const createPicking = (model: Model, flow: ReturnType<typeof createFlow>, measure: Measure) => {
  const [pick, setPick] = createSignal<Pick>(EMPTY_PICK);
  const [toggled, setToggled] = createSignal<ReadonlySet<string>>(new Set());
  // Another measurement, or the run of what was picked closed: what was
  // picked is done with. While Clean asks and while its run is shown, the
  // pick stays: the rows keep saying what is being cleaned. (Compared as
  // values: the view is read again with the same measurement often.)
  const snapshot = createMemo(() => model.view()?.snapshot);
  createEffect(on(snapshot, () => setPick(EMPTY_PICK), { defer: true }));
  const showsRun = createMemo(() => runOf(flow.flow()) !== null);
  createEffect(
    on(showsRun, (now, was) => {
      if (was === true && !now) setPick(EMPTY_PICK);
    }),
  );
  const run = createMemo(() => {
    const shown = runOf(flow.flow());
    return shown === null ? null : stepsByAction(shown.run, shown.selected);
  });
  const tree: TreeCtx = {
    get pick() {
      return pick();
    },
    onPick: setPick,
    get frozen() {
      return (
        measure.running() ||
        !model.fresh() ||
        flow.flow()._tag !== "Overview" ||
        flow.pending() !== null ||
        flow.preparing()
      );
    },
    get run() {
      return run();
    },
    iconOf: model.icons.iconOf,
    locked: false,
    onIgnore: (owner) => {
      if (owner.ignoreKey === null) return;
      setPick(dropLeaves(pick(), leavesOf(owner)));
      model.keeps.ignore({ key: owner.ignoreKey, label: owner.label });
    },
    onUnkeep: (owner) => model.keeps.unignore({ key: owner.id, label: owner.label }),
    get toggled() {
      return toggled();
    },
    onToggle: (id) => setToggled(toggleOpen(toggled(), id)),
  };
  return { pick, setPick, tree };
};

type Flow = ReturnType<typeof createFlow>;
export type Picking = ReturnType<typeof createPicking>;

const List = (props: {
  model: Model;
  flow: Flow;
  picking: Picking;
  measure: Measure;
  hover: HoverLink;
}) => {
  const [open, setOpen] = createSignal<ReadonlySet<RowKey>>(new Set());
  // The apps' icons are asked for once their tree is read, so they are there
  // when the Apps row opens.
  createEffect(() => {
    const tree = props.model.trees().get("Apps");
    const apps = [...(tree?.roots ?? []), ...(tree?.kept ?? [])];
    props.model.icons.want(
      apps.flatMap((root) => (root._tag === "Group" && root.bundle !== null ? [root.bundle] : [])),
    );
  });
  const activity = createMemo((): ActivityInput => {
    const shown = runOf(props.flow.flow());
    return {
      measured: props.model.view() !== null,
      known: props.measure.screen() === "Measured" || props.measure.screen() === "FirstRun",
      measuring: measuringKeys(props.measure.job()),
      cleaning: shown === null ? new Map() : cleanActivities(shown.run, shown.selected),
    };
  });
  return (
    <>
      <Show when={props.model.view()}>{(view) => <Decisions view={view()} />}</Show>
      <CategoryList
        view={props.model.view()}
        activity={activity()}
        hover={props.hover}
        trees={props.model.trees()}
        pending={props.measure.screen() === "Pending" || props.measure.screen() === "Failed"}
        items={props.model.rowsItems()}
        onRetry={props.model.items.refresh}
        ctx={props.picking.tree}
        open={open()}
        onExpand={(key) => setOpen(toggleOpen(open(), key))}
      />
      <Show when={props.model.view()}>{(view) => <SkippedDrivers view={view()} />}</Show>
    </>
  );
};

// One layout from the first frame: the header, the rows and the bottom bar are there before
// anything is read, with placeholders where values are missing, and stay while anything is read
// again. Only the CLI's own "there is no config" takes the rows' place.
export const DiskPanel = (props: { measure: Measure; feed: StatusFeed }) => {
  const ctx = usePlugin<Definition>();
  const panel = usePanel();
  // A run that ended took some of the measurement shown: it is read again, as it stands now.
  const flow = createFlow(ctx.client, {
    known: props.feed.known,
    refresh: () => {
      props.feed.refresh();
      props.measure.reload();
    },
  });
  const model = createModel(props.measure);
  const picking = createPicking(model, flow, props.measure);
  const hover = createHover();
  const chosen = createMemo(() => selectedByCategory(picking.pick(), model.treeList() ?? []));
  const noConfig = () => {
    const status = props.feed.status();
    return status._tag === "Known" && status.value === null;
  };
  return (
    <div
      class="mc-panel"
      data-tip-bounds
      data-compact={panel.placement() === "mobile"}
      data-reserve={panel.reserve()}
    >
      <Header measure={props.measure} view={model.view()} chosen={chosen()} hover={hover} />
      <div class="mc-body">
        <Show when={!noConfig()} fallback={<NoConfig />}>
          <List model={model} flow={flow} picking={picking} measure={props.measure} hover={hover} />
        </Show>
      </div>
      <Show when={!noConfig()}>
        <Dock model={model} flow={flow} picking={picking} measure={props.measure} />
      </Show>
    </div>
  );
};
