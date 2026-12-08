// Found by roles, labels, text and data attributes, never by layout classes (lint:
// local/no-class-selector). Every read is one expression in the page.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { setTimeout as sleep } from "node:timers/promises";
import { Schema } from "effect";
import { Rect } from "../driver/src/protocol.ts";
import type { Page } from "./page.ts";

// Page-side: the panel's parts.
const PARTS = String.raw`
  const list = document.querySelector('[aria-label="Categories"]');
  const panel = (() => { let el = list; while (el && !(el.querySelector("footer") && el.querySelector('[role="img"]'))) el = el.parentElement; return el; })();
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  const text = (el) => (el?.innerText ?? "").replace(/\s+/g, " ").trim();
  const rowOf = (chevron) => chevron.closest("li")?.querySelector(":scope > div");
  const categoryRows = () => list ? [...list.querySelectorAll(':scope > li')].map((li) => {
    const chevron = li.querySelector(':scope > div button[aria-label^="Show "]');
    const row = chevron && rowOf(chevron);
    return row && { li, row, label: chevron.getAttribute("aria-label").slice(5), key: row.querySelector("[data-category]")?.dataset.category ?? "" };
  }).filter(Boolean) : [];
  const owners = () => panel ? [...panel.querySelectorAll('[role="checkbox"][aria-label^="Include "][aria-label$=" in this cleanup"]')]
    .map((check) => ({ check, row: check.closest("li")?.querySelector(":scope > div"), label: check.getAttribute("aria-label").slice(8, -16) }))
    .filter((one) => one.row && !one.row.matches('[aria-label="Categories"] > li > div')) : [];
`;

export const inPage = (body: string) => `(() => { ${PARTS}; ${body} })()`;

export const CategoryLayout = Schema.Struct({
  label: Schema.String,
  row: Rect,
  title: Rect,
  figure: Schema.NullOr(Rect),
});
export type CategoryLayout = typeof CategoryLayout.Type;

export const ListLayout = Schema.Struct({
  header: Schema.Struct({ row: Rect, title: Rect, figure: Schema.NullOr(Rect) }),
  rows: Schema.Array(CategoryLayout),
});
export type ListLayout = typeof ListLayout.Type;

export const Stop = Schema.Struct({
  label: Schema.String,
  whole: Schema.Boolean,
  checked: Schema.Boolean,
  // Greyed: its driver withholds it.
  disabled: Schema.Boolean,
  color: Schema.String,
  background: Schema.String,
  border: Schema.String,
  fontWeight: Schema.String,
});
export type Stop = typeof Stop.Type;

export const Owner = Schema.Struct({
  label: Schema.String,
  category: Schema.String,
  checked: Schema.String,
  figure: Schema.String,
  stops: Schema.Array(Stop),
  row: Rect,
});
export type Owner = typeof Owner.Type;

// Where the header's and every category row's title and figure are.
const LAYOUT = inPage(String.raw`
  const head = document.querySelector('[data-head="true"]');
  const cells = (row) => [...row.children];
  const titleOf = (row, words) => [...row.querySelectorAll("span, button")].find((el) => text(el) === words && el.children.length === 0) ?? row.querySelector(":scope > :nth-child(4)");
  const figureOf = (row) => { const last = cells(row).at(-1); return last && last.getBoundingClientRect().width > 0 ? [...last.querySelectorAll("*")].find((el) => el.children.length === 0 && text(el) !== "") ?? last : null; };
  return {
    header: { row: box(head), title: box(titleOf(head, "Category")), figure: box(figureOf(head)) },
    rows: categoryRows().map(({ row, label }) => ({ label, row: box(row), title: box(titleOf(row, label)), figure: box(figureOf(row)) })),
  };
`);

// Every owner row shown, with its depth stops and how they look.
const OWNERS = inPage(String.raw`
  const categoryOf = (row) => { const li = row.closest('[aria-label="Categories"] > li'); return li?.querySelector('button[aria-label^="Show "]')?.getAttribute("aria-label").slice(5) ?? ""; };
  const look = (button) => { const s = getComputedStyle(button); return { color: s.color, background: s.backgroundColor, border: s.borderColor, fontWeight: s.fontWeight }; };
  return owners().map(({ check, row, label }) => {
    const group = row.querySelector('[role="radiogroup"][aria-label^="How deep to clean "]');
    const stops = group ? [...group.querySelectorAll('[role="radio"]')].map((button) => ({ label: text(button), whole: button.dataset.whole === "true", checked: button.getAttribute("aria-checked") === "true", disabled: button.disabled, ...look(button) })) : [];
    const end = [...row.children].at(-1);
    return { label, category: categoryOf(row), checked: check.getAttribute("aria-checked") ?? "", figure: text(end), stops, row: box(row) };
  });
`);

export const CategoryDepth = Schema.Struct({
  options: Schema.Array(Schema.Struct({ label: Schema.String, whole: Schema.Boolean })),
  // The lit option; null: mixed.
  lit: Schema.NullOr(Schema.String),
});
export type CategoryDepth = typeof CategoryDepth.Type;

const categoryDepthGroup = (category: string) =>
  `[role="radiogroup"][aria-label="How deep to clean all of ${category}"]`;

export class Disk {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  // Opens the panel from the status bar's "Disk" button.
  async open() {
    await this.page.waitForTarget({ selector: "button", text: "Disk", exact: false }, 60_000);
    await this.page.click({ selector: "button", text: "Disk", exact: false });
    await this.page.waitFor(inPage("return categoryRows().length > 0;"), "the Disk panel", 60_000);
  }

  async panelRect() {
    return this.page.eval(inPage("return box(panel);"), Rect);
  }

  async layout() {
    return this.page.eval(LAYOUT, ListLayout);
  }

  async footer() {
    return this.page.eval(inPage(`return text(panel.querySelector("footer"));`), Schema.String);
  }

  // The footer's text once nothing is being read any more and it stays the
  // same for two reads in a row.
  async settledFooter(timeoutMs = 60_000) {
    const until = Date.now() + timeoutMs;
    let last = "";
    while (Date.now() < until) {
      const now = await this.footer();
      const settled = now !== "" && !now.includes("Reading what was measured");
      if (settled && now === last) return now;
      last = settled ? now : "";
      await sleep(300);
    }
    throw new Error(`the footer did not settle: "${last}"`);
  }

  async expand(category: string) {
    const shown = { selector: `button[aria-label="Show ${category}"]` };
    const open = await this.page.eval(
      `document.querySelector('button[aria-label="Show ${category}"]')?.getAttribute("aria-expanded")`,
      Schema.NullOr(Schema.String),
    );
    if (open !== "true") await this.page.click(shown);
    await this.page.waitFor(
      inPage(
        `return owners().some((one) => one.row.closest('[aria-label="Categories"] > li')?.querySelector('button[aria-label="Show ${category}"]'));`,
      ),
      `the owners of ${category}`,
    );
  }

  // Waits for the icons of the installed apps shown (a PNG each, not the
  // generic glyph).
  async waitForIcons(apps: ReadonlyArray<string>) {
    const checks = apps.map(
      (app) => `[role="checkbox"][aria-label="Include ${app} in this cleanup"]`,
    );
    await this.page.waitFor(
      `${JSON.stringify(checks)}.every((check) => document.querySelector(check)?.closest("li").querySelector("img")?.src.startsWith("data:image/png"))`,
      `the icons of ${apps.join(", ")}`,
      60_000,
    );
  }

  async owners() {
    return this.page.eval(OWNERS, Schema.Array(Owner));
  }

  async owner(label: string) {
    const found = (await this.owners()).find((one) => one.label === label);
    if (found === undefined) throw new Error(`no owner ${label}`);
    return found;
  }

  async scrollTo(selector: string, block: "start" | "end" | "center") {
    await this.page.eval(
      `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "${block}", behavior: "instant" })`,
      Schema.Unknown,
    );
    await sleep(300);
  }

  // Clicks an owner's depth stop and waits for its figure to follow.
  async chooseStop(owner: string, stop: string) {
    await this.page.click({
      selector: `[role="radiogroup"][aria-label="How deep to clean ${owner}"] [role="radio"]`,
      text: stop,
    });
    await this.page.waitFor(
      `document.querySelector('[role="radiogroup"][aria-label="How deep to clean ${owner}"] [aria-checked="true"]')?.innerText.trim() === ${JSON.stringify(stop)}`,
      `${owner} at ${stop}`,
    );
  }

  async tick(owner: string) {
    await this.page.click({
      selector: `[role="checkbox"][aria-label="Include ${owner} in this cleanup"]`,
    });
  }

  // The rows an owner holds, its chevron opened: each row's words (its own
  // row first is not among them).
  async holdings(owner: string) {
    const chevron = `button[aria-label="Show what ${owner} holds"]`;
    const expanded = `document.querySelector(${JSON.stringify(chevron)})?.getAttribute("aria-expanded")`;
    const open = await this.page.eval(expanded, Schema.NullOr(Schema.String));
    if (open === null) return [];
    // Retried: on the real data the list was once seen back at its top
    // between revealing the chevron and the click (cause not found yet).
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if ((await this.page.eval(expanded, Schema.NullOr(Schema.String))) === "true") break;
      await this.page.click({ selector: chevron });
      await sleep(500);
    }
    await this.page.waitFor(`${expanded} === "true"`, `the rows of ${owner}`);
    return this.page.eval(
      inPage(
        `const li = document.querySelector(${JSON.stringify(chevron)}).closest("li"); return [...li.querySelectorAll(":scope li > div")].map((row) => text(row));`,
      ),
      Schema.Array(Schema.String),
    );
  }

  // Whether an owner's checkbox can be clicked.
  async checkable(owner: string) {
    return this.page.eval(
      `!document.querySelector('[role="checkbox"][aria-label="Include ${owner} in this cleanup"]')?.disabled`,
      Schema.Boolean,
    );
  }

  // The "?" of an owner: hovered, its tooltip's and the panel's rectangles.
  async tooltipOf(owner: string) {
    const question = `[role="checkbox"][aria-label="Include ${owner} in this cleanup"]`;
    await this.page.eval(
      `document.querySelector('${question}')?.closest("li").querySelector('button[aria-label="Why & what happens"]').scrollIntoView({ block: "nearest", behavior: "instant" })`,
      Schema.Unknown,
    );
    const anchor = await this.page.eval(
      inPage(
        `return box(document.querySelector('${question}')?.closest("li").querySelector('button[aria-label="Why & what happens"]'));`,
      ),
      Schema.NullOr(Rect),
    );
    if (anchor === null) throw new Error(`${owner} has no "?"`);
    await this.page.input([
      { _tag: "MouseMove", x: anchor.x + anchor.width / 2, y: anchor.y + anchor.height / 2 },
    ]);
    // This "?"'s own tip, by the id it is described by: the tip of the "?"
    // the pointer left may still be closing.
    const ownTip = `document.getElementById(document.querySelector('${question}')?.closest("li").querySelector('button[aria-label="Why & what happens"]')?.getAttribute("aria-describedby") ?? "")`;
    await this.page.waitFor(
      `(() => { const tip = ${ownTip}; return tip?.getAttribute("role") === "tooltip" && getComputedStyle(tip).visibility === "visible"; })()`,
      `the tooltip of ${owner}`,
    );
    const tip = await this.page.eval(inPage(`return box(${ownTip});`), Rect);
    return { anchor, tip, panel: await this.panelRect() };
  }

  // The words of an owner's "?" tooltip, hovered open.
  async tooltipText(owner: string) {
    await this.tooltipOf(owner);
    const question = `[role="checkbox"][aria-label="Include ${owner} in this cleanup"]`;
    return this.page.eval(
      inPage(
        `return text(document.getElementById(document.querySelector('${question}')?.closest("li").querySelector('button[aria-label="Why & what happens"]')?.getAttribute("aria-describedby") ?? ""));`,
      ),
      Schema.String,
    );
  }

  // A category's depth segment: its options and the one lit.
  async categoryDepth(category: string) {
    const group = categoryDepthGroup(category);
    return this.page.eval(
      inPage(String.raw`
        const group = document.querySelector('${group}');
        const options = group ? [...group.querySelectorAll('[role="radio"]')] : [];
        return {
          options: options.map((one) => ({ label: text(one), whole: one.dataset.whole === "true" })),
          lit: options.map((one) => one.getAttribute("aria-checked") === "true" ? text(one) : null).find((one) => one !== null) ?? null,
        };`),
      CategoryDepth,
    );
  }

  // Picks a depth for every owner of a category, and waits for it to light.
  async chooseCategoryDepth(category: string, depth: string) {
    const group = categoryDepthGroup(category);
    await this.page.click({ selector: `${group} [role="radio"]`, text: depth });
    await this.page.waitFor(
      `document.querySelector('${group} [aria-checked="true"]')?.innerText.trim() === ${JSON.stringify(depth)}`,
      `${category} at ${depth}`,
    );
  }

  // The bar's segment of a category: how hovering draws it.
  async segmentHover(category: string) {
    return this.page.eval(
      `document.querySelector('[role="img"] [data-category="${category}"]')?.dataset.hover ?? null`,
      Schema.NullOr(Schema.String),
    );
  }

  // The bar's widest category segment: its category key and where it is.
  async widestSegment() {
    return this.page.eval(
      inPage(String.raw`
        const segments = [...document.querySelectorAll('[role="img"] [data-category]')].map((el) => ({ category: el.dataset.category, rect: box(el) }));
        return segments.toSorted((a, b) => b.rect.width - a.rect.width)[0] ?? null;`),
      Schema.NullOr(Schema.Struct({ category: Schema.String, rect: Rect })),
    );
  }

  // Whether the category's row (by its key, as its dot names it) is lit up.
  async rowHot(key: string) {
    return this.page.eval(
      inPage(
        `return categoryRows().find((one) => one.key === ${JSON.stringify(key)})?.row.dataset.hot ?? null;`,
      ),
      Schema.NullOr(Schema.String),
    );
  }
}
