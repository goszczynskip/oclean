// The panel's bottom bar: one line, one height in every state (its text is cut, never wrapped),
// the primary action last. What it shows is dockBarModel.ts's; this file only draws it.
import { For, type JSX, Show } from "solid-js";
import { usePlugin } from "@opencode/plugin/gui";
import type { IconName } from "@opencode/plugin/gui";
import type { Definition } from "../definition.ts";
import { Button, IconButton } from "../ui/host.tsx";
import { Spinner } from "../ui/Placeholder.tsx";
import type { Bar, BarAct, BarButton } from "./dockBarModel.ts";

const useIcons = () => {
  const ctx = usePlugin<Definition>();
  return (act: BarAct): IconName | undefined => {
    if (act._tag === "Pause") return ctx.icons.pause;
    if (act._tag === "Resume") return ctx.icons.play;
    if (act._tag === "Stop") return "stop";
    if (act._tag === "MeasureNow") return "refresh";
    return undefined;
  };
};

const withIcon = (icon: IconName | undefined) => (icon === undefined ? {} : { icon });

const BarControl = (props: { button: BarButton; onAct: (act: BarAct) => void }) => {
  const iconOf = useIcons();
  return (
    <Show
      when={props.button.iconOnly ? iconOf(props.button.act) : undefined}
      fallback={
        <Button
          size="small"
          variant={props.button.look}
          {...withIcon(iconOf(props.button.act))}
          disabled={!props.button.enabled}
          busy={props.button.busy}
          onClick={() => props.onAct(props.button.act)}
        >
          <span class="mc-bar-label" title={props.button.label}>
            {props.button.label}
          </span>
        </Button>
      }
    >
      {(icon) => (
        <IconButton
          icon={icon()}
          label={props.button.label}
          size="small"
          variant="ghost"
          disabled={!props.button.enabled}
          onClick={() => props.onAct(props.button.act)}
        />
      )}
    </Show>
  );
};

export const DockBar = (props: {
  bar: Bar;
  onAct: (act: BarAct) => void;
  // Before the text: the run's progress toggle, when a run is shown.
  lead?: JSX.Element;
  refusal?: boolean;
}) => (
  <footer class="mc-foot mc-bar" data-refusal={props.refusal === true ? "true" : undefined}>
    {props.lead}
    <Show when={props.bar.spinner}>
      <Spinner />
    </Show>
    <span class="mc-stack mc-grow mc-tight" data-bar-text="true">
      <span
        class="mc-label"
        classList={{
          "mc-small": props.bar.tone !== "strong",
          "mc-muted": props.bar.tone === "muted",
          "mc-danger": props.bar.tone === "danger",
          "mc-strong": props.bar.tone === "strong",
        }}
        title={props.bar.text}
      >
        {props.bar.text}
        <Show when={props.bar.warn}>
          {(warn) => <span class="mc-danger">{` · ${warn()}`}</span>}
        </Show>
      </span>
      <Show when={props.bar.detail}>
        {(detail) => (
          <span
            class="mc-label mc-small"
            classList={{
              "mc-danger": props.bar.tone === "danger",
              "mc-muted": props.bar.tone !== "danger",
            }}
            title={detail()}
          >
            {detail()}
          </span>
        )}
      </Show>
    </span>
    <For each={props.bar.secondary}>
      {(button) => <BarControl button={button} onAct={props.onAct} />}
    </For>
    <Show when={props.bar.primary}>
      {(button) => (
        <span data-primary="true">
          <BarControl button={button()} onAct={props.onAct} />
        </span>
      )}
    </Show>
  </footer>
);
