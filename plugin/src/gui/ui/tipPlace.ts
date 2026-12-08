// Fixed positions, so the scrolling list never clips it; `withinOrigin` converts window numbers to
// those of the box a fixed element is placed in (a transformed ancestor makes one: the host's panel
// does).
export interface Rect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

// A box in the window: where it starts and how big it is.
export interface Box extends Size {
  readonly top: number;
  readonly left: number;
}

export interface TipPlace {
  readonly top: number;
  readonly left: number;
  readonly above: boolean;
}

const GAP = 6;
const MARGIN = 8;
// The tip starts a little before its "?".
const LEAD = 10;

export const TIP_WIDTH = 380;

export const tipWidth = (bounds: Size) =>
  Math.max(0, Math.min(TIP_WIDTH, bounds.width - 2 * MARGIN));

export const placeTip = (anchor: Rect, tip: Size, bounds: Box): TipPlace => {
  const below = bounds.top + bounds.height - anchor.bottom - GAP - MARGIN;
  const over = anchor.top - bounds.top - GAP - MARGIN;
  const above = tip.height > below && over > below;
  const top = above
    ? Math.max(bounds.top + MARGIN, anchor.top - GAP - tip.height)
    : anchor.bottom + GAP;
  const rightmost = bounds.left + bounds.width - tip.width - MARGIN;
  const left = Math.max(bounds.left + MARGIN, Math.min(anchor.left - LEAD, rightmost));
  return { top, left, above };
};

// The place in the coordinates of the box the tip is positioned in, whose
// corner is at `origin` in the window.
export const withinOrigin = (
  place: TipPlace,
  origin: { readonly top: number; readonly left: number },
): TipPlace => ({ ...place, top: place.top - origin.top, left: place.left - origin.left });
