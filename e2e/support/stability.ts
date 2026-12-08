// What moved between two looks at the panel: every category row's box, its title's start and its
// figure's right edge, and the header's height. The panel promises none of them moves while
// anything is read (plugin/src/gui/ui/Placeholder.tsx); a scenario measures before, during and
// after a slow read and writes the shifts beside its screenshots.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { Rect } from "../driver/src/protocol.ts";
import type { Disk, ListLayout } from "./disk.ts";
import type { Page } from "./page.ts";

export interface Look {
  readonly name: string;
  readonly layout: ListLayout;
  readonly header: Rect | null;
  // Missing values shown as placeholders (data-placeholder).
  readonly placeholders: number;
  // Each category row's title cell and control cell (its presets), by label.
  readonly cells: ReadonlyArray<{
    readonly label: string;
    readonly title: number;
    readonly control: number;
    // The figure's own box's right edge (a figure or its placeholder).
    readonly figureEdge: number | null;
  }>;
}

export interface Shift {
  readonly from: string;
  readonly to: string;
  // The most any row's box, title, title cell or figure edge moved, in CSS pixels.
  readonly rows: number;
  readonly titles: number;
  readonly titleCells: number;
  readonly controlCells: number;
  readonly figureEdges: number;
  readonly header: number;
  readonly compared: number;
}

const LOOK = String.raw`(() => {
  const list = document.querySelector('[aria-label="Categories"]');
  let panel = list; while (panel && !(panel.querySelector("footer") && panel.querySelector('[role="img"]'))) panel = panel.parentElement;
  const header = panel?.querySelector("header");
  const r = header?.getBoundingClientRect();
  const cells = list ? [...list.querySelectorAll(":scope > li")].flatMap((li) => {
    const chevron = li.querySelector(':scope > div button[aria-label^="Show "]');
    const row = chevron?.closest("li")?.querySelector(":scope > div");
    if (!row) return [];
    return [{ label: chevron.getAttribute("aria-label").slice(5), title: row.children[3].getBoundingClientRect().width, control: row.children[4].getBoundingClientRect().width, figureEdge: row.children[6].firstElementChild ? row.children[6].firstElementChild.getBoundingClientRect().right : null }];
  }) : [];
  return { header: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null, placeholders: panel ? panel.querySelectorAll("[data-placeholder]").length : 0, cells };
})()`;

const Cell = Schema.Struct({
  label: Schema.String,
  title: Schema.Number,
  control: Schema.Number,
  figureEdge: Schema.NullOr(Schema.Number),
});
const Seen = Schema.Struct({
  header: Schema.NullOr(Rect),
  placeholders: Schema.Number,
  cells: Schema.Array(Cell),
});

export const look = async (disk: Disk, page: Page, name: string): Promise<Look> => {
  const seen = await page.eval(LOOK, Seen);
  return { name, layout: await disk.layout(), ...seen };
};

const most = (values: ReadonlyArray<number>) => values.reduce((top, one) => Math.max(top, one), 0);

// How far everything moved from `a` to `b`, over the rows both show.
export const shiftOf = (a: Look, b: Look): Shift => {
  const before = new Map(a.layout.rows.map((row) => [row.label, row]));
  const pairs = b.layout.rows.flatMap((row) => {
    const was = before.get(row.label);
    return was === undefined ? [] : [[was, row] as const];
  });
  const box = pairs.map(([was, now]) =>
    most([
      Math.abs(was.row.x - now.row.x),
      Math.abs(was.row.y - now.row.y),
      Math.abs(was.row.width - now.row.width),
      Math.abs(was.row.height - now.row.height),
    ]),
  );
  const cellsBefore = new Map(a.cells.map((cell) => [cell.label, cell]));
  const cellPairs = b.cells.flatMap((cell) => {
    const was = cellsBefore.get(cell.label);
    return was === undefined ? [] : [[was, cell] as const];
  });
  return {
    from: a.name,
    to: b.name,
    rows: most(box),
    titles: most(pairs.map(([was, now]) => Math.abs(was.title.x - now.title.x))),
    titleCells: most(cellPairs.map(([was, now]) => Math.abs(was.title - now.title))),
    controlCells: most(cellPairs.map(([was, now]) => Math.abs(was.control - now.control))),
    figureEdges: most(
      cellPairs.flatMap(([was, now]) =>
        was.figureEdge === null || now.figureEdge === null
          ? []
          : [Math.abs(was.figureEdge - now.figureEdge)],
      ),
    ),
    header:
      a.header === null || b.header === null ? 0 : Math.abs(a.header.height - b.header.height),
    compared: pairs.length,
  };
};

// The shifts, beside the screenshots (layout-shift.json), and in the log.
export const report = async (page: Page, shifts: ReadonlyArray<Shift>) => {
  await writeFile(join(page.artifacts, "layout-shift.json"), JSON.stringify(shifts, null, 2));
  for (const one of shifts) {
    console.log(
      `layout shift ${one.from} → ${one.to}: rows ${one.rows}px, titles ${one.titles}px, title cells ${one.titleCells}px, control cells ${one.controlCells}px, figure edges ${one.figureEdges}px, header ${one.header}px over ${one.compared} rows`,
    );
  }
};
