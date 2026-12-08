// Only an option that removes its owner whole is tinted red. Fewer than two options show nothing,
// unless the one is a whole removal, which only its segment picks.
import { For, type JSX, Show } from "solid-js";

export interface SegmentOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly title?: string;
  // It removes the owner whole (Delete app, Remove repo, Delete VM, Remove worktree).
  readonly whole?: boolean;
  // Before the label: the risk mark of an option that loses data.
  readonly mark?: JSX.Element;
  readonly disabled?: boolean;
}

export const Segmented = <T extends string>(props: {
  label: string;
  options: ReadonlyArray<SegmentOption<T>>;
  value: T | null;
  onChange: (value: T) => void;
  disabled?: boolean;
  title?: string | undefined;
}) => (
  <Show when={props.options.length >= 2 || props.options.some((option) => option.whole === true)}>
    <span
      class="mc-segmented"
      role="radiogroup"
      aria-label={props.label}
      title={props.title}
      data-mixed={props.value === null}
    >
      <Show when={props.value === null}>
        <span class="mc-mixed" aria-label="mixed">
          –
        </span>
      </Show>
      <For each={props.options}>
        {(option) => (
          <button
            type="button"
            role="radio"
            class="mc-option"
            aria-checked={option.value === props.value}
            data-whole={option.whole === true}
            disabled={props.disabled === true || option.disabled === true}
            title={option.title}
            onClick={(event) => {
              event.stopPropagation();
              props.onChange(option.value);
            }}
          >
            {option.mark}
            {option.label}
          </button>
        )}
      </For>
    </span>
  </Show>
);
