// A category's Kept group and its locked owners (owner decision 2026-12-05), found by labels:
// the group's chevron "Show what is kept", an owner's lock "Kept: why".
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import type { Page } from "./page.ts";

export const KeptGroup = Schema.Struct({
  title: Schema.String,
  open: Schema.Boolean,
  owners: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      disabled: Schema.Boolean,
      tone: Schema.NullOr(Schema.String),
      lock: Schema.Boolean,
    }),
  ),
});
export type KeptGroup = typeof KeptGroup.Type;

// An owner's row: the one that holds its checkbox.
export const rowOf = (owner: string) =>
  `div[data-reserve-control]:has(> span [aria-label="Include ${owner} in this cleanup"])`;

const lockOf = (owner: string) => `${rowOf(owner)} button[aria-label="Kept: why"]`;

const categoryOf = (category: string) =>
  `[aria-label="Categories"] > li:has(button[aria-label="Show ${category}"])`;

const chevronOf = (category: string) =>
  `${categoryOf(category)} button[aria-label="Show what is kept"]`;

// Clicks a button of an owner's row by its words (Ignore, Stop keeping).
export const clickInRow = (page: Page, owner: string, words: string) =>
  page.click({ selector: "button", text: words, within: rowOf(owner) });

// Whether the owner's row shows its lock.
export const isLocked = (page: Page, owner: string) =>
  page.eval(`!!document.querySelector(${JSON.stringify(lockOf(owner))})`, Schema.Boolean);

// The group's row title, whether it is open, and the owners shown in it; null without one.
export const keptGroup = (page: Page, category: string) =>
  page.eval(
    String.raw`(() => {
      const text = (el) => (el?.innerText ?? "").replace(/\s+/g, " ").trim();
      const li = document.querySelector(${JSON.stringify(`${categoryOf(category)} li:has(> div button[aria-label="Show what is kept"])`)});
      if (!li) return null;
      const owners = [...li.querySelectorAll(':scope > ul [role="checkbox"][aria-label^="Include "]')].map((check) => {
        const row = check.closest("div[data-reserve-control]");
        return {
          label: check.getAttribute("aria-label").slice(8, -" in this cleanup".length),
          disabled: check.disabled,
          tone: row?.dataset.tone ?? null,
          lock: !!row?.querySelector('button[aria-label="Kept: why"]'),
        };
      });
      const chevron = li.querySelector('button[aria-label="Show what is kept"]');
      const title = [...li.querySelectorAll(":scope > div button")].find((one) => !one.hasAttribute("aria-label"));
      return { title: text(title), open: chevron.getAttribute("aria-expanded") === "true", owners };
    })()`,
    Schema.NullOr(KeptGroup),
  );

// Opens the group, and waits for it.
export const openKept = async (page: Page, category: string) => {
  if ((await keptGroup(page, category))?.open !== true) {
    await page.click({ selector: chevronOf(category) });
  }
  await page.waitFor(
    `document.querySelector(${JSON.stringify(chevronOf(category))})?.getAttribute("aria-expanded") === "true"`,
    `the Kept group of ${category}`,
  );
};

// A kept owner's lock, hovered open: the words of its tip.
export const lockTip = async (page: Page, owner: string) => {
  await page.hover({ selector: lockOf(owner) });
  const tip = `document.getElementById(document.querySelector(${JSON.stringify(lockOf(owner))})?.getAttribute("aria-describedby") ?? "")`;
  await page.waitFor(
    `(() => { const tip = ${tip}; return tip?.getAttribute("role") === "tooltip" && getComputedStyle(tip).visibility === "visible"; })()`,
    `the lock of ${owner}`,
  );
  return page.eval(
    String.raw`(${tip}?.innerText ?? "").replace(/\s+/g, " ").trim()`,
    Schema.String,
  );
};
