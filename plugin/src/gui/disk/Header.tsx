// Measuring starts only from here.
import { Show } from "solid-js";
import { usePlugin } from "@opencode/plugin/gui";
import type { MeasureView, StepCategory } from "../../rpc.ts";
import { Button, Icon, IconButton, Tooltip } from "../ui/host.tsx";
import type { Definition } from "../definition.ts";
import { diskBar } from "../diskBar.ts";
import { measuredAt } from "../diskModel.ts";
import { EXPLAINER, isStale, measuringProgress } from "../measureModel.ts";
import type { Measure } from "../measureState.ts";
import { Bar } from "../ui/Bar.tsx";
import { Placeholder } from "../ui/Placeholder.tsx";
import { human } from "../words.ts";
import {
  figuresOf,
  headerFigures,
  hoverOf,
  linkedKey,
  measuringTip,
  type VolumeFigures,
} from "./headerModel.ts";
import type { RowKey } from "./listModel.ts";
import { expectedOf } from "./measurePhases.ts";

export interface HoverLink {
  readonly hovered: RowKey | null;
  readonly onHover: (key: RowKey | null) => void;
}

const Figures = (props: { volume: VolumeFigures }) => {
  const ctx = usePlugin<Definition>();
  const figures = () => headerFigures(props.volume);
  return (
    <Tooltip value={figures().tooltip} placement="bottom">
      <span class="mc-line mc-small mc-volume">
        <Icon name={ctx.icons.database} size="small" class="mc-muted" />
        <span class="mc-strong mc-num">{figures().available}</span>
        <span class="mc-muted">·</span>
        <Icon name={ctx.icons.diskEmpty} size="small" class="mc-muted" />
        <span class="mc-num mc-muted">{figures().total}</span>
      </span>
    </Tooltip>
  );
};

// While measuring, how long it should take and has taken; else how old the
// measurement is (both tick with the polls).
const whenWords = (measure: Measure, view: MeasureView | null) => {
  const job = measure.job();
  if (job._tag === "Running") {
    return `Measuring · ${measuringProgress(measure.now() - job.startedAt, job.expectedMs)}`;
  }
  // Clicked, the start not answered yet: measuring from now on.
  if (measure.starting()) {
    const expected = view === null ? null : Math.max(1, view.expectedSeconds) * 1000;
    return `Measuring · ${measuringProgress(0, expected)}`;
  }
  if (view === null) return "Not measured yet";
  const now = Math.floor(measure.now() / 1000);
  return `${measuredAt(view.takenAt, now)}${isStale(view.takenAt, now) ? " · older than a day" : ""}`;
};

// When the measurement shown was taken; in its place, a placeholder until
// the stored one is read, or why a read failed (what is shown stays).
const When = (props: { measure: Measure; view: MeasureView | null }) => {
  const pending = () => props.measure.screen() === "Pending";
  return (
    <span
      class="mc-grow mc-label mc-small mc-muted mc-end mc-num"
      title={props.measure.failure() ?? undefined}
      data-measure-when
      data-measuring={props.measure.running()}
    >
      <Show
        when={props.measure.failure()}
        fallback={
          <Show when={!pending()} fallback={<Placeholder width="label" />}>
            {whenWords(props.measure, props.view)}
          </Show>
        }
      >
        {(message) => <span class="mc-danger">Not read just now: {message()}</span>}
      </Show>
    </span>
  );
};

const failureOf = (measure: Measure) => {
  const job = measure.job();
  return job._tag === "Failed" ? job.message : null;
};

const MeasureButton = (props: { measure: Measure; view: MeasureView | null }) => {
  const tip = () =>
    props.measure.running()
      ? measuringTip(props.measure.job(), props.measure.now(), expectedOf(props.view))
      : EXPLAINER;
  // The same button while measuring (the header's text says so; a click
  // then returns the job going): the header keeps its layout.
  return (
    <Tooltip value={tip()} placement="bottom">
      <Button size="small" icon="refresh" onClick={() => props.measure.measureNow()}>
        Measure
      </Button>
    </Tooltip>
  );
};

// The plugin's settings screen: what is kept, the folders, the schedule.
const SettingsLink = () => {
  const ctx = usePlugin<Definition>();
  return (
    <Tooltip
      value="Mac cleanup settings: what is always kept, folders, schedule"
      placement="bottom"
    >
      <IconButton
        icon="sliders"
        size="small"
        label="Settings"
        onClick={() => ctx.layout.settings("mac-cleanup")}
      />
    </Tooltip>
  );
};

export const Header = (props: {
  measure: Measure;
  view: MeasureView | null;
  // What is selected for a cleanup, by category.
  chosen: ReadonlyMap<StepCategory, number>;
  hover: HoverLink;
}) => {
  const volume = () => figuresOf(props.view, props.measure.volume());
  // The stored measurement was read (or the first one is still to take).
  const known = () => {
    const screen = props.measure.screen();
    return screen === "Measured" || screen === "FirstRun";
  };
  // The bar keeps its place, empty until the volume is known.
  const barLabel = () => {
    const shown = volume();
    if (shown !== null) return `${human(shown.used)} used, ${human(shown.available)} available`;
    return known() ? "The volume could not be read" : "Reading the volume";
  };
  const segments = () => {
    const shown = volume();
    if (props.view !== null) return diskBar(props.view, props.chosen);
    if (shown === null) return [];
    const used = shown.used / shown.total;
    return [
      {
        key: "used",
        fraction: used,
        kind: "used",
        category: null,
        title: `Used · ${human(shown.used)}`,
      } as const,
    ];
  };
  return (
    <header class="mc-head">
      <div class="mc-line">
        <Show
          when={volume()}
          fallback={
            <Show
              when={!known()}
              fallback={<span class="mc-small mc-muted">The volume could not be read.</span>}
            >
              <span class="mc-small">
                <Placeholder width="figure" />
              </span>
            </Show>
          }
        >
          {(shown) => <Figures volume={shown()} />}
        </Show>
        <When measure={props.measure} view={props.view} />
        <MeasureButton measure={props.measure} view={props.view} />
        <SettingsLink />
      </div>
      <Bar
        label={barLabel()}
        segments={segments()}
        hover={{
          of: (key) => hoverOf(key, props.hover.hovered),
          on: (key) => props.hover.onHover(key === null ? null : linkedKey(key)),
        }}
      />
      <Show when={failureOf(props.measure)}>
        {(message) => (
          <span class="mc-wrap mc-small mc-danger">Measuring did not finish: {message()}</span>
        )}
      </Show>
    </header>
  );
};
