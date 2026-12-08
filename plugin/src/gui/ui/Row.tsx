// Every cell is always there, empty or not, so the columns line up from a category down to a leaf.
import { type JSX, Show } from "solid-js";
import { Icon } from "./host.tsx";

export type RowTone = "failed" | "covered" | "muted" | "pending";

export interface Chevron {
  readonly open: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}

export interface RowProps {
  readonly chevron?: Chevron | null | undefined;
  readonly check?: JSX.Element;
  readonly icon?: JSX.Element;
  // The title's words; with onTitle a button (it expands the row).
  readonly title: JSX.Element;
  readonly onTitle?: (() => void) | undefined;
  // After the title: risk marks, a pull request, the "?".
  readonly marks?: JSX.Element;
  readonly sub?: JSX.Element;
  // The line under the title wraps rather than ending in an ellipsis.
  readonly subWraps?: boolean;
  readonly control?: JSX.Element;
  // The control's column keeps its width whether the control shows or not.
  readonly reserveControl?: boolean;
  readonly action?: JSX.Element;
  readonly figure?: JSX.Element;
  readonly tone?: RowTone | undefined;
  readonly hot?: boolean;
  // A title with a line under it.
  readonly tall?: boolean;
  // The list's header row: its titles name the columns.
  readonly head?: boolean;
}

const ChevronButton = (props: { chevron: Chevron }) => (
  <button
    type="button"
    class="mc-hit"
    aria-expanded={props.chevron.open}
    aria-label={props.chevron.label}
    onClick={() => props.chevron.onToggle()}
  >
    <span class="mc-chevron" data-open={props.chevron.open}>
      <Icon name="chevron-right" size="small" />
    </span>
  </button>
);

const Title = (props: Pick<RowProps, "title" | "onTitle" | "chevron">) => (
  <Show when={props.onTitle} fallback={props.title}>
    {(onTitle) => (
      <button
        type="button"
        class="mc-hit"
        aria-expanded={props.chevron?.open}
        onClick={() => onTitle()()}
      >
        {props.title}
      </button>
    )}
  </Show>
);

export const Row = (props: RowProps) => (
  <div
    class="mc-row"
    data-tone={props.tone}
    data-hot={props.hot === true}
    data-tall={props.tall === true}
    data-head={props.head === true}
    data-reserve-control={props.reserveControl === true}
  >
    <span class="mc-row-cell">
      <Show when={props.chevron}>{(chevron) => <ChevronButton chevron={chevron()} />}</Show>
    </span>
    <span class="mc-row-cell">{props.check}</span>
    <span class="mc-row-cell">{props.icon}</span>
    <span class="mc-row-main">
      <span class="mc-row-title">
        <Title title={props.title} onTitle={props.onTitle} chevron={props.chevron} />
        {props.marks}
      </span>
      <Show when={props.sub}>
        <span
          class="mc-small mc-faint"
          classList={{ "mc-label": props.subWraps !== true, "mc-wrap": props.subWraps === true }}
        >
          {props.sub}
        </span>
      </Show>
    </span>
    <span class="mc-row-end">{props.control}</span>
    <span class="mc-row-end">{props.action}</span>
    <span class="mc-row-end">{props.figure}</span>
  </div>
);

// A list of rows; `roots` separates its items with a line (a category's
// owners), a Tree inside a TreeItem draws connectors to its parent instead.
export const Tree = (props: { children: JSX.Element; roots?: boolean; label?: string }) => (
  <ul class="mc-tree" classList={{ "mc-roots": props.roots === true }} aria-label={props.label}>
    {props.children}
  </ul>
);

export const TreeItem = (props: { children: JSX.Element; onHover?: (on: boolean) => void }) => (
  <li
    class="mc-tree-item"
    onMouseEnter={() => props.onHover?.(true)}
    onMouseLeave={() => props.onHover?.(false)}
  >
    {props.children}
  </li>
);

// Under a row: why it failed, in the title's column.
export const RowWhy = (props: { children: JSX.Element }) => (
  <div class="mc-row-why">{props.children}</div>
);
