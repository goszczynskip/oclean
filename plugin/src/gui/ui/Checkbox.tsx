// The click stays with it: a row around it never sees it.
import { Show } from "solid-js";
import { Icon } from "./host.tsx";
import type { Tick } from "./tick.ts";

const ARIA: Record<Tick, "false" | "mixed" | "true"> = {
  none: "false",
  some: "mixed",
  all: "true",
};

export const Checkbox = (props: {
  tick: Tick;
  label: string;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) => (
  <button
    type="button"
    role="checkbox"
    class="mc-check"
    aria-checked={ARIA[props.tick]}
    aria-label={props.label}
    disabled={props.disabled}
    onClick={(event) => {
      event.stopPropagation();
      props.onChange(props.tick !== "all");
    }}
  >
    <Show when={props.tick !== "none"}>
      <Icon name={props.tick === "all" ? "check-small" : "dash"} size="small" />
    </Show>
  </button>
);
