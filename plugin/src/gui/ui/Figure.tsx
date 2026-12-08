import { type JSX, Show } from "solid-js";

const percent = (fraction: number) => `${(Math.max(0, Math.min(1, fraction)) * 100).toFixed(1)}%`;

export const Figure = (props: {
  // "1.2" and " of 17.2 GB".
  value: string;
  rest: string;
  // Of the meter, 0 to 1.
  meter: number;
  zero: boolean;
  small?: boolean | undefined;
  sub?: JSX.Element;
  ok?: boolean | undefined;
  faint?: boolean | undefined;
}) => (
  <div class="mc-figure" data-small={props.small === true}>
    <span class="mc-num" classList={{ "mc-faint": props.faint === true }}>
      <span
        classList={{
          "mc-strong": !props.zero,
          "mc-muted": props.zero,
          "mc-success": props.ok === true,
        }}
      >
        {props.value}
      </span>
      <span class="mc-muted">{props.rest}</span>
    </span>
    <span class="mc-meter">
      <span class="mc-meter-fill" style={{ width: percent(props.meter) }} />
    </span>
    <Show when={props.sub}>
      <span class="mc-figure-sub">{props.sub}</span>
    </Show>
  </div>
);

export const FigureWord = (props: {
  children: JSX.Element;
  title?: string | undefined;
  small?: boolean;
  sub?: string | undefined;
}) => (
  <div class="mc-figure" data-small={props.small !== false} title={props.title}>
    <span class="mc-num mc-faint">{props.children}</span>
    <Show when={props.sub}>{(sub) => <span class="mc-figure-sub">{sub()}</span>}</Show>
  </div>
);
