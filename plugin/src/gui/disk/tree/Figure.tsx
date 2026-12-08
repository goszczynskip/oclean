import { type JSX, Match, Show, Switch } from "solid-js";
import { Figure, FigureWord } from "../../ui/Figure.tsx";
import { type AtLeast, EXACT, type Figure as FigureModel, ofParts } from "./figures.ts";
import { phaseWords, type RunFigure, type StepAt } from "./runFigures.ts";

export const OfFigure = (props: {
  selected: number;
  total: number;
  atLeast?: AtLeast;
  small?: boolean;
  // Of the bar, 0 to 1; the share selected by default.
  meter?: number;
  sub?: JSX.Element;
  ok?: boolean;
  faint?: boolean;
}) => {
  const parts = () => ofParts(props.selected, props.total, props.atLeast ?? EXACT);
  const meter = () =>
    props.meter ?? (props.total > 0 ? Math.min(1, props.selected / props.total) : 0);
  return (
    <Figure
      value={parts()[0]}
      rest={parts()[1]}
      meter={meter()}
      zero={props.selected === 0}
      small={props.small}
      sub={props.sub}
      ok={props.ok}
      faint={props.faint}
    />
  );
};

export const FigureView = (props: { figure: FigureModel }) => (
  <Switch>
    <Match when={props.figure._tag === "Of" && props.figure}>
      {(of) => (
        <OfFigure selected={of().selected} total={of().could} atLeast={of().atLeast} small />
      )}
    </Match>
    <Match when={props.figure._tag === "Included"}>
      <FigureWord title="Taken by the whole removal above">included</FigureWord>
    </Match>
    <Match when={props.figure._tag === "Dash"}>
      <FigureWord>—</FigureWord>
    </Match>
  </Switch>
);

const runSub = (figure: RunFigure) => {
  if (figure.failed > 0) return <span class="mc-danger">{`${figure.failed} failed`}</span>;
  if (!figure.finished) return "freed";
  return figure.skipped > 0 ? `freed · ${figure.skipped} skipped` : "freed";
};

// A row during a cleaning; `could` for a row not in it.
export const RunFigureView = (props: {
  figure: RunFigure | null;
  could: number;
  small: boolean;
}) => (
  <Show
    when={props.figure}
    fallback={
      <OfFigure
        selected={0}
        total={props.could}
        small={props.small}
        faint
        sub={props.small ? undefined : "not in this cleaning"}
      />
    }
  >
    {(figure) => (
      <OfFigure
        selected={figure().freed}
        total={figure().total}
        small={props.small}
        meter={figure().total > 0 ? figure().freed / figure().total : 0}
        ok={figure().finished && figure().failed === 0 && figure().freed > 0}
        sub={props.small ? undefined : runSub(figure())}
      />
    )}
  </Show>
);

export const StepFigure = (props: { step: StepAt }) => (
  <OfFigure
    selected={props.step.freed}
    total={props.step.frees}
    small
    meter={props.step.phase === "Done" ? 1 : 0}
    ok={props.step.phase === "Done"}
    sub={
      <span classList={{ "mc-danger": props.step.phase === "Failed" }}>
        {phaseWords(props.step.phase)}
      </span>
    }
  />
);
