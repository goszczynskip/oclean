// What they say is the caller's; how they look is here.
import { type IconName, usePlugin } from "@opencode/plugin/gui";
import { Show } from "solid-js";
import type { PrState } from "../disk/contract.ts";
import type { Definition } from "../definition.ts";
import { Icon } from "./host.tsx";

export type MarkTone = "caution" | "danger";

export const RiskMark = (props: { tone: MarkTone; title: string }) => {
  const ctx = usePlugin<Definition>();
  return (
    <span
      class="mc-mark"
      data-tone={props.tone}
      title={props.title}
      role="img"
      aria-label={props.title}
    >
      <Icon name={ctx.icons.risk} size="small" />
    </span>
  );
};

export const PrMark = (props: { state: PrState; text: string; title: string }) => {
  const ctx = usePlugin<Definition>();
  const icons: Record<PrState, IconName> = {
    open: ctx.icons.prOpen,
    merged: ctx.icons.prMerged,
    closed: ctx.icons.prClosed,
    draft: ctx.icons.prDraft,
  };
  return (
    <span class="mc-pr" data-state={props.state} title={props.title}>
      <Icon name={icons[props.state]} size="small" />
      {props.text}
    </span>
  );
};

export const BranchMark = () => {
  const ctx = usePlugin<Definition>();
  return (
    <span class="mc-mark">
      <Icon name={ctx.icons.gitBranch} size="small" />
    </span>
  );
};

export const DirtyMark = (props: { count: number }) => (
  <Show when={props.count > 0}>
    <span class="mc-dirty" title={`${props.count} uncommitted files`}>
      ●
    </span>
  </Show>
);
