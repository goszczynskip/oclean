import type { StepCategory } from "../../rpc.ts";
import { type JSX, Show } from "solid-js";

export const Card = (props: {
  children: JSX.Element;
  row?: boolean;
  sticky?: boolean;
  tone?: "info" | "warning" | undefined;
  label?: string;
}) => (
  <section
    class="mc-card"
    data-row={props.row === true}
    data-sticky={props.sticky === true}
    data-tone={props.tone}
    aria-label={props.label}
  >
    {props.children}
  </section>
);

export const Badge = (props: { children: JSX.Element; tone?: "warning" }) => (
  <span class="mc-badge" data-tone={props.tone}>
    {props.children}
  </span>
);

// A category's colour, or what macOS purges by itself (hatched).
export type DotColour = StepCategory | "Purgeable";

export const Dot = (props: {
  category: DotColour;
  active?: boolean;
  muted?: boolean;
  title?: string | null;
}) => (
  <span
    class="mc-dot"
    data-category={props.category}
    data-active={props.active === true}
    data-muted={props.muted === true}
    title={props.title ?? undefined}
    aria-busy={props.active === true}
  />
);

// An app's icon; without one, a blank tile of the same size.
export const AppIcon = (props: { src: string | null }) => (
  <Show when={props.src} fallback={<span class="mc-appicon mc-appicon-blank" />}>
    {(src) => <img class="mc-appicon" src={src()} alt="" draggable={false} />}
  </Show>
);
