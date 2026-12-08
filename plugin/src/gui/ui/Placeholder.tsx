// Where data is really missing, and only there: a slot that keeps the size of what will fill it
// (a size's width, a figure's lines, an icon's box, a row's height), so nothing moves when it
// arrives. Never a loader in place of a panel or a screen: what is known stays shown, and the
// host's Loader is used here only (lint local/no-panel-loader).
import { For, type JSX } from "solid-js";
import { Loader } from "./host.tsx";

// How wide a missing value is: a word ("12 GB"), a figure ("1.2 of 17.2 GB"),
// a label ("Measured 3 h ago"), a whole line.
export type SlotWidth = "word" | "figure" | "label" | "line";

// A missing value in a line of text, as tall as the text.
export const Placeholder = (props: { width: SlotWidth }) => (
  <span class="mc-placeholder-slot" data-placeholder={props.width} aria-hidden="true">
    <span class="mc-placeholder" data-width={props.width} />
  </span>
);

// A figure not known yet: its number's line and its meter, the same height
// as the figure (ui/Figure.tsx).
export const FigurePlaceholder = (props: { small?: boolean; sub?: JSX.Element }) => (
  <div class="mc-figure" data-small={props.small === true} aria-busy="true">
    <span class="mc-num">
      <Placeholder width="figure" />
    </span>
    <span class="mc-meter" />
    {props.sub}
  </div>
);

// A control not known yet (a segmented control's options): its height, a
// typical width, at the end of its column.
export const ControlPlaceholder = () => (
  <span class="mc-placeholder-control" data-placeholder="control" aria-hidden="true" />
);

// Something acts here now, in a box of an icon's size.
export const Spinner = () => (
  <span class="mc-spinner" aria-busy="true">
    <Loader size="small" />
  </span>
);

// A list not read yet, as rows of its height (a screen's body before its
// first answer): the screen keeps its frame and its controls.
export const PlaceholderRows = (props: { count: number; label: string }) => (
  <div class="mc-placeholder-rows" aria-busy="true" aria-label={props.label}>
    <For each={Array.from({ length: props.count }, (_, at) => at)}>
      {(at) => (
        <div class="mc-placeholder-row">
          <Placeholder width={at % 2 === 0 ? "label" : "line"} />
        </div>
      )}
    </For>
  </div>
);
