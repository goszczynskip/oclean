// Rows stay mounted by position while their items change, so a poll does not close them.
import { type Accessor, createSignal, Index, type JSX, Show } from "solid-js";
import { Icon } from "./host.tsx";
import { type StepperItem, type StepperRow, stepperRows } from "./stepperModel.ts";

export type StepperExtra = (id: string) => JSX.Element;

const Mark = (props: { row: StepperRow }) => (
  <span class="mc-rail-mark">
    <Show
      when={props.row.icon}
      fallback={<span class="mc-step-dot" data-running={props.row.state === "Running"} />}
    >
      {(icon) => (
        <span class="mc-toned" data-tone={props.row.tone}>
          <Icon name={icon()} size="small" />
        </span>
      )}
    </Show>
  </span>
);

const Label = (props: { row: StepperRow; open: boolean; toggle: () => void }) => (
  <Show
    when={props.row.children.length > 0}
    fallback={
      <span class="mc-label mc-toned" data-tone={props.row.tone === "muted" ? "muted" : "base"}>
        {props.row.label}
      </span>
    }
  >
    <button type="button" class="mc-hit" aria-expanded={props.open} onClick={() => props.toggle()}>
      <Icon name={props.open ? "chevron-down" : "chevron-right"} size="small" class="mc-muted" />
      <span class="mc-label">{props.row.label}</span>
    </button>
  </Show>
);

const Step = (props: { row: Accessor<StepperRow>; extra: StepperExtra | undefined }) => {
  // The owner's choice, once they toggled the row; until then its item's.
  const [chosen, setChosen] = createSignal<boolean | null>(null);
  const open = () => chosen() ?? props.row().open ?? false;
  return (
    <li class="mc-step" aria-label={`${props.row().label}: ${props.row().state}`}>
      <span class="mc-rail">
        <Mark row={props.row()} />
        <Show when={!props.row().last}>
          <span class="mc-rail-line" data-filled={props.row().filled} />
        </Show>
      </span>
      <div class="mc-step-body">
        <div class="mc-step-head">
          <Label row={props.row()} open={open()} toggle={() => setChosen(!open())} />
          <Show when={props.row().detail}>
            {(detail) => (
              <span class="mc-step-detail mc-toned" data-tone={props.row().tone} title={detail()}>
                {detail()}
              </span>
            )}
          </Show>
        </div>
        <Show when={props.extra}>{(extra) => extra()(props.row().id)}</Show>
        <Show when={open() && props.row().children.length > 0}>
          <div class="mc-step-children">
            <Stepper items={props.row().children} label={props.row().label} />
          </div>
        </Show>
      </div>
    </li>
  );
};

export const Stepper = (props: {
  items: ReadonlyArray<StepperItem>;
  label: string;
  extra?: StepperExtra;
}) => (
  <ol class="mc-stepper" aria-label={props.label}>
    <Index each={stepperRows(props.items)}>{(row) => <Step row={row} extra={props.extra} />}</Index>
  </ol>
);
