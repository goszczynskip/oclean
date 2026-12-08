// The annex over the bottom bar and the bar: one primary action, there (owner decision
// 2026-12-06). The bar is dockBarModel.ts's pure function of the panel's state and of the annex.
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import type { Measure } from "../measureState.ts";
import { IconButton } from "../ui/host.tsx";
import { Stepper } from "../ui/Stepper.tsx";
import { Annex } from "./Annex.tsx";
import { type Annex as AnnexShown, annexOf } from "./annexModel.ts";
import { KeptToast } from "./KeptToast.tsx";
import type { Model, Picking } from "./DiskPanel.tsx";
import { type BarAct, barOf, type DockState } from "./dockBarModel.ts";
import { DockBar } from "./DockBar.tsx";
import { runOf } from "./flowModel.ts";
import type { FlowState as Flow } from "./flowState.ts";
import { groupItems, progressGroups } from "./progressGroups.ts";
import { runBarOf } from "./runBarModel.ts";
import { type BottomBar, bottomBarOf, chosenOf } from "./tree/figures.ts";
import { EMPTY_PICK } from "./tree/pick.ts";

// The cleaning's groups, over the bar while a run is shown and the owner opened them.
const Progress = (props: { flow: Flow; open: boolean }) => (
  <Show when={props.open ? runOf(props.flow.flow()) : null}>
    {(shown) => (
      <div class="mc-dock-progress">
        <Stepper
          label="Cleaning"
          items={groupItems(progressGroups(shown().run, shown().selected))}
        />
      </div>
    )}
  </Show>
);

const lostWords = (message: string | null) =>
  message === null ? null : `The run could not be read just now (${message}); reading again…`;

// The panel's state as the bottom bar reads it.
const dockStateOf = (
  props: { model: Model; flow: Flow; measure: Measure },
  bar: BottomBar,
  refusal: string | null,
): DockState => {
  const flow = props.flow.flow();
  if (flow._tag !== "Overview") {
    return { _tag: "Run", run: runBarOf(flow, props.flow.acting()) };
  }
  const screen = props.measure.screen();
  const measured = props.model.view() !== null;
  if (screen === "Pending" || screen === "Failed") return { _tag: "Reading" };
  if (props.measure.running() && !measured) return { _tag: "Measuring" };
  if (!measured) return { _tag: "Unmeasured" };
  if (refusal !== null) {
    return { _tag: "Refused", measuring: props.measure.running(), picked: bar.picked };
  }
  const failure = props.model.items.failure();
  if (failure !== null) return { _tag: "ItemsFailed", message: failure };
  return {
    _tag: "Ready",
    bar,
    measuring: props.measure.running(),
    preparing: props.flow.preparing(),
  };
};

interface DockProps {
  readonly model: Model;
  readonly flow: Flow;
  readonly picking: Picking;
  readonly measure: Measure;
}

// Emptying what the run shown put in the Trash: asked first (the annex says what goes, the bar's
// Delete for good confirms it), then emptied (owner decision 2026-12-05).
const createTrash = (flow: Flow) => {
  const [step, setStep] = createSignal<"Idle" | "Asking" | "Emptying">("Idle");
  return {
    step,
    ask: () => setStep("Asking"),
    keep: () => setStep("Idle"),
    empty: async () => {
      setStep("Emptying");
      await flow.emptyTrash();
      setStep("Idle");
    },
  };
};

type Trash = ReturnType<typeof createTrash>;

// What the annex asks to confirm of the Trash, while the owner is asked.
const trashConfirmOf = (state: DockState, trash: Trash) =>
  state._tag === "Run" && state.run._tag === "Done" && trash.step() !== "Idle"
    ? (state.run.trash?.confirm ?? null)
    : null;

// What each of the bar's buttons does.
const createActs = (props: DockProps, annex: () => AnnexShown, trash: Trash) => {
  const clean = () => {
    const view = props.model.view();
    const chosen = chosenOf(props.picking.pick(), props.model.treeList() ?? []);
    if (view !== null) void props.flow.clean(chosen, view);
  };
  const measureNow = () => props.measure.measureNow();
  return (what: BarAct) => {
    const flow = props.flow;
    const shown = annex();
    const entry = shown._tag === "Apps" || shown._tag === "Ask" ? shown.entry : null;
    const skip = entry?.ask.options.find((option) => option.effect === "Skip");
    switch (what._tag) {
      case "Clean":
        return clean();
      case "Clear":
        return props.picking.setPick(EMPTY_PICK);
      case "MeasureAgain":
        return measureNow();
      case "RetryItems":
        return props.model.items.refresh();
      case "CloseApps":
        return void flow.closeOpen();
      case "SkipApps":
        return entry === null || skip === undefined ? undefined : void flow.answer(entry.ask, skip);
      case "Go":
        return void flow.go();
      case "Cancel":
        return flow.cancel();
      case "Option":
        return entry === null ? undefined : void flow.answer(entry.ask, what.option);
      case "Pause":
        return void flow.pause();
      case "Resume":
        return void flow.resume();
      case "Stop":
        return void flow.stop();
      case "MeasureNow":
        trash.keep();
        flow.back();
        return measureNow();
      case "Close":
        trash.keep();
        return flow.back();
      case "EmptyTrash":
        return trash.ask();
      case "KeepTrash":
        return trash.keep();
      case "DeleteForGood":
        return void trash.empty();
    }
  };
};

// The annex over the bottom bar, and the bar: one primary action, there.
export const Dock = (props: DockProps) => {
  const [progress, setProgress] = createSignal(false);
  const selection = createMemo(() => bottomBarOf(props.picking.pick(), props.model.treeList()));
  // As the measurement's view says it, or the preflight Clean asked found.
  const refusal = () => {
    const view = props.model.view();
    if (view === null) return null;
    return view.startRefusal ?? props.flow.refusalOf(view.snapshot);
  };
  const trash = createTrash(props.flow);
  const state = createMemo((): DockState => {
    const now = dockStateOf(props, selection(), refusal());
    return now._tag === "Run" ? { ...now, emptying: trash.step() === "Emptying" } : now;
  });
  const annex = createMemo(() =>
    annexOf({
      refusal: state()._tag === "Refused" ? refusal() : null,
      pending: props.flow.pending(),
      asks: props.flow.asks(),
      emptyTrash: trashConfirmOf(state(), trash),
    }),
  );
  const bar = createMemo(() => barOf(state(), annex()));
  // The apps to close are shown with their own icons.
  createEffect(() => {
    const shown = annex();
    if (shown._tag !== "Apps") return;
    props.model.icons.want(
      shown.apps.flatMap((entry) => (entry.app.bundle === null ? [] : [entry.app.bundle])),
    );
  });
  const act = createActs(props, annex, trash);
  const notice = () =>
    props.flow.notice() ??
    (props.flow.flow()._tag === "Overview" ? null : lostWords(props.flow.lost()));
  return (
    <div class="mc-dock">
      <KeptToast keeps={props.model.keeps} />
      <Progress flow={props.flow} open={progress()} />
      <Annex
        annex={annex()}
        iconOf={props.model.icons.iconOf}
        onCloseApp={(bundleId) => void props.flow.closeApp(bundleId)}
      />
      <Show when={notice()}>
        {(text) => (
          <span
            class="mc-small mc-wrap mc-dock-line"
            classList={{
              "mc-danger": props.flow.flow()._tag !== "Overview",
              "mc-muted": props.flow.flow()._tag === "Overview",
            }}
          >
            {text()}
          </span>
        )}
      </Show>
      <DockBar
        bar={bar()}
        onAct={act}
        refusal={state()._tag === "Refused"}
        lead={
          <Show when={runOf(props.flow.flow())}>
            <IconButton
              icon={progress() ? "chevron-down" : "chevron-right"}
              label={progress() ? "Hide the progress" : "Show the progress"}
              size="small"
              variant="ghost"
              pressed={progress()}
              onClick={() => setProgress(!progress())}
            />
          </Show>
        }
      />
    </div>
  );
};
