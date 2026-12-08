// Placed fixed inside the nearest `data-tip-bounds` box (tipPlace.ts), so the scrolling list never
// cuts it off.
import { createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import { type Box, placeTip, type TipPlace, tipWidth, withinOrigin } from "./tipPlace.ts";

// Label and words, one pair a line.
type TipRows = ReadonlyArray<readonly [string, string]>;

const windowBox = (): Box => ({
  top: 0,
  left: 0,
  width: window.innerWidth,
  height: window.innerHeight,
});

// The box the tip stays in: the nearest one marked so, else the window.
const boundsOf = (anchor: HTMLElement): Box => {
  const marked = anchor.closest("[data-tip-bounds]");
  if (marked === null) return windowBox();
  const rect = marked.getBoundingClientRect();
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
};

// Where the box the fixed tip is placed in starts in the window: the window
// itself, or a transformed ancestor (the host's panel) that offsets it. `at`
// is where the tip is placed in that box now.
const originOf = (tip: HTMLElement, at: { top: number; left: number }) => {
  const rect = tip.getBoundingClientRect();
  return { top: rect.top - at.top, left: rect.left - at.left };
};

const Rows = (props: { rows: TipRows }) => (
  <dl class="mc-tip-rows">
    <For each={props.rows}>
      {([label, value]) => (
        <>
          <dt class="mc-tip-label">{label}</dt>
          <dd class="mc-tip-value">{value}</dd>
        </>
      )}
    </For>
  </dl>
);

// `glyph` in place of the "?" (a kept owner's lock), and `label` what it is called.
export const InfoTip = (props: { rows: TipRows; label?: string; glyph?: JSX.Element }) => {
  const [hovered, setHovered] = createSignal(false);
  const [pinned, setPinned] = createSignal(false);
  const [place, setPlace] = createSignal<TipPlace | null>(null);
  const [width, setWidth] = createSignal(tipWidth(windowBox()));
  // The tip describes its "?" (aria-describedby): what it says, and which
  // tip is this "?"'s while another one closes.
  const tipId = createUniqueId();
  let anchor: HTMLButtonElement | undefined;
  const open = () => (hovered() || pinned()) && props.rows.length > 0;
  const measure = (tip: HTMLElement) => {
    if (anchor === undefined) return;
    const bounds = boundsOf(anchor);
    setWidth(tipWidth(bounds));
    const size = { width: tip.offsetWidth, height: tip.offsetHeight };
    const placed = placeTip(anchor.getBoundingClientRect(), size, bounds);
    const origin = originOf(tip, place() ?? { top: 0, left: 0 });
    setPlace(withinOrigin(placed, origin));
  };
  return (
    <span
      class="mc-line"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        if (!pinned()) setPlace(null);
      }}
    >
      <button
        ref={(element) => {
          anchor = element;
        }}
        type="button"
        class="mc-q"
        data-glyph={props.glyph === undefined ? undefined : "icon"}
        aria-label={props.label ?? "Why & what happens"}
        aria-expanded={open()}
        aria-describedby={open() ? tipId : undefined}
        onFocus={() => setHovered(true)}
        onBlur={() => {
          setHovered(false);
          setPinned(false);
          setPlace(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") setPinned(false);
        }}
        onClick={(event) => {
          event.stopPropagation();
          setPinned(!pinned());
        }}
      >
        {props.glyph ?? "?"}
      </button>
      <Show when={open()}>
        <span
          ref={(tip) => queueMicrotask(() => measure(tip))}
          id={tipId}
          class="mc-tip"
          role="tooltip"
          data-above={place()?.above === true}
          style={{
            width: `${width()}px`,
            top: `${place()?.top ?? 0}px`,
            left: `${place()?.left ?? 0}px`,
            visibility: place() === null ? "hidden" : "visible",
          }}
        >
          <Rows rows={props.rows} />
        </span>
      </Show>
    </span>
  );
};
