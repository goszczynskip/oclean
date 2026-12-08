// Nothing here measures by itself, nor follows the routed session: the launcher, the strip and the
// panel's tab read the stored measurement only, so switching sessions costs the disk nothing.
import {
  Command,
  type IconName,
  MenuItem,
  Panel,
  type PanelTab,
  type SetupContext,
  Slot,
} from "@opencode/plugin/gui";
import { createMemo, Show } from "solid-js";
import { openDisk } from "./actions.tsx";
import type { Definition } from "./definition.ts";
import { DiskPanel } from "./disk/DiskPanel.tsx";
import { badgeLabel, badgeTitle, diskIconOf } from "./diskBadge.ts";
import type { DiskIcon } from "./ui/icons.ts";
import { Icon } from "./ui/host.tsx";
import type { Measure } from "./measureState.ts";
import type { StatusFeed } from "./statusFeed.ts";
import { messageOf, nowSeconds } from "./words.ts";

// One object for as long as the plugin runs, so the strip never renders its
// label again.
const diskTab: PanelTab = { id: "disk", title: "Disk" };

type Ctx = SetupContext<Definition>;

// A drive whose bar shows how full the disk is, or sweeping while measuring.
const iconOf = (ctx: Ctx, measure: Measure) => {
  const { icons } = ctx;
  const byName = new Map<DiskIcon, IconName>([
    ["disk0", icons.disk0],
    ["disk1", icons.disk1],
    ["disk2", icons.disk2],
    ["disk3", icons.disk3],
    ["disk4", icons.disk4],
    ["diskEmpty", icons.diskEmpty],
    ["diskMeasuring", icons.diskMeasuring],
  ]);
  return byName.get(diskIconOf(measure.view(), measure.running())) ?? icons.diskEmpty;
};

// The window's bottom strip: the disk in a few visible words, at its end.
// Clicking it opens the Disk panel; it never measures.
const BottomLabel = (props: { ctx: Ctx; measure: Measure; showDisk: () => void }) => (
  <div class="mc-strip">
    <button
      type="button"
      class="mc-strip-button"
      title={badgeTitle(props.measure.view(), props.measure.running(), nowSeconds())}
      onClick={() => props.showDisk()}
    >
      <Icon name={iconOf(props.ctx, props.measure)} size="small" />
      <span class="mc-label">
        {badgeLabel(props.measure.view(), props.measure.running(), props.measure.volume())}
      </span>
    </button>
  </div>
);

const addLaunchers = (ctx: Ctx, measure: Measure, feed: StatusFeed, showDisk: () => void) => {
  // The + launcher and the new tab page of every session. It says nothing
  // about the routed session (no `opened`): read here, every session switch
  // would contribute the item anew. Its icon changes only with the disk.
  const icon = createMemo(() => iconOf(ctx, measure));
  ctx.add(MenuItem, (): MenuItem => ({
    menu: "session.panel",
    id: "disk",
    title: ctx.t("disk.title"),
    icon: icon(),
    description: ctx.t("disk.description"),
    run: showDisk,
  }));

  // Unless config.json's disk_strip hides it (shown until the status says).
  ctx.add(Slot, {
    at: "window.bottom",
    render: () => (
      <Show when={feed.known()?.diskStrip !== false}>
        <BottomLabel ctx={ctx} measure={measure} showDisk={showDisk} />
      </Show>
    ),
  });
};

const addCommands = (ctx: Ctx, measure: Measure, showDisk: () => void) => {
  ctx.add(Command, () => ({
    id: "disk",
    title: ctx.t("command.disk"),
    keywords: "cleanup disk space free reclaim",
    run: showDisk,
  }));

  ctx.add(Command, () => ({
    id: "measure",
    title: ctx.t("command.measure"),
    keywords: "cleanup disk space measure refresh",
    slash: { name: "measure-disk" },
    run: () => {
      measure.measureNow();
      ctx.toast.show({
        title: ctx.t("measure.started"),
        description: ctx.t("measure.startedDetail"),
        actions: [{ label: ctx.t("disk.title"), run: showDisk }],
      });
    },
  }));
};

export const addDisk = (ctx: Ctx, measure: Measure, feed: StatusFeed) => {
  const showDisk = () => {
    openDisk(ctx).catch((error: unknown) =>
      ctx.toast.show({
        title: ctx.t("disk.openFailed"),
        description: messageOf(error),
        variant: "error",
      }),
    );
  };

  // Without `wide`: asking for the wider session minimum reflowed the
  // conversation each time the panel opened.
  ctx.add(Panel, {
    id: "disk",
    region: "side",
    mobile: { title: ctx.t("disk.title"), order: 50, kind: "menu", icon: ctx.icons.disk2 },
    list: (input) => (input.open.includes(diskTab.id) ? [diskTab] : []),
    render: () => <DiskPanel measure={measure} feed={feed} />,
  });
  addLaunchers(ctx, measure, feed, showDisk);
  addCommands(ctx, measure, showDisk);
};
