export interface Target {
  // A CSS selector the element matches (default: any element).
  readonly selector?: string;
  // Its visible text: equal to this, or containing it with `exact: false`.
  readonly text?: string;
  readonly exact?: boolean;
  // Only inside the first element this selector matches.
  readonly within?: string;
  // Which of the matches, in document order (default: the first).
  readonly nth?: number;
}

export const describe = (target: Target) =>
  [
    target.selector ?? "",
    target.text === undefined ? "" : `"${target.text}"`,
    target.within === undefined ? "" : `in ${target.within}`,
    target.nth === undefined ? "" : `#${target.nth}`,
  ]
    .filter((part) => part !== "")
    .join(" ");

// The helpers, as the page runs them. Matching by text keeps the deepest
// elements: an element whose child matches too is not itself a match.
export const HELPERS = String.raw`
(() => {
  if (globalThis.__oclean) return;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) !== 0;
  };
  const textOf = (el) => (el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
  const matchesText = (el, t) =>
    t.text === undefined || (t.exact === false ? textOf(el).includes(t.text) : textOf(el) === t.text);
  const all = (t) => {
    const root = t.within ? document.querySelector(t.within) : document;
    if (!root) return [];
    const found = [...root.querySelectorAll(t.selector ?? "*")].filter(
      (el) => visible(el) && matchesText(el, t),
    );
    if (t.text === undefined) return found;
    return found.filter((el) => !found.some((other) => other !== el && el.contains(other)));
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  const find = (t) => all(t)[t.nth ?? 0] ?? null;
  globalThis.__oclean = { visible, textOf, all, find, rect };
})();
`;

// An expression that runs `body` (which may use `h`, the helpers, and `t`,
// the target) in the page.
export const withTarget = (target: Target, body: string) =>
  `(() => { ${HELPERS}; const h = globalThis.__oclean; const t = ${JSON.stringify(target)}; ${body} })()`;
