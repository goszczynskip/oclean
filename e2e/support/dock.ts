// The Disk panel's bottom bar and the box over it (the annex): read as the owner sees them, by
// roles, labels and data attributes.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import { Rect } from "../driver/src/protocol.ts";
import { inPage } from "./disk.ts";
import type { Page } from "./page.ts";

// The bottom bar: where it is, what it says, and its buttons' words, the primary last.
export const BarLook = Schema.Struct({
  box: Rect,
  text: Schema.String,
  buttons: Schema.Array(Schema.String),
  // The primary's words; null when it has none.
  primary: Schema.NullOr(Schema.String),
});
export type BarLook = typeof BarLook.Type;

// The apps to close in the box over the bar, each with its status slot's words.
export const AnnexApp = Schema.Struct({
  app: Schema.String,
  name: Schema.String,
  status: Schema.String,
  said: Schema.String,
  // Its row's own Close is there.
  close: Schema.Boolean,
});
export type AnnexApp = typeof AnnexApp.Type;

export const bar = (page: Page) =>
  page.eval(
    inPage(String.raw`
        const foot = panel.querySelector("footer");
        const buttons = [...foot.querySelectorAll("button")];
        const primary = foot.querySelector('[data-primary="true"] button');
        return {
          box: box(foot),
          text: text(foot.querySelector("[data-bar-text]")),
          buttons: buttons.map((one) => text(one) || one.getAttribute("aria-label") || ""),
          primary: primary ? text(primary) : null,
        };
      `),
    BarLook,
  );

export const annexApps = (page: Page) =>
  page.eval(
    inPage(String.raw`
        return [...panel.querySelectorAll('[aria-label="Apps to close"] > li')].map((li) => {
          const slot = li.querySelector("[data-status]");
          return {
            app: li.dataset.app ?? "",
            name: text(li.querySelector("[data-app-name]")),
            status: slot?.dataset.status ?? "",
            said: text(slot),
            close: [...li.querySelectorAll("button")].some((b) => text(b) === "Close"),
          };
        });
      `),
    Schema.Array(AnnexApp),
  );
