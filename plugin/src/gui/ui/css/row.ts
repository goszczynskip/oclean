import { color, font, motion, radius, size, space } from "../tokens.ts";

const columns = [
  size.colChevron,
  size.colCheck,
  size.colIcon,
  "minmax(0, 1fr)",
  "auto",
  size.colAction,
  size.colFigure,
].join(" ");

// A row whose control column is reserved (a category's presets).
const reservedColumns = [
  size.colChevron,
  size.colCheck,
  size.colIcon,
  "minmax(0, 1fr)",
  `minmax(${size.colPresets}, auto)`,
  size.colAction,
  size.colFigure,
].join(" ");

// Where a row's title starts, from the row's own left edge.
const titleX = `calc(${size.rowPadX} + ${size.colChevron} + ${size.colCheck} + ${size.colIcon} + 3 * ${size.colGap})`;

// The parent's chevron's centre, from a child item's left edge.
const lineX = `calc(${size.rowPadX} + ${size.colChevron} / 2 - ${size.indent})`;

const row = `
.mc-row { display: grid; grid-template-columns: ${columns}; align-items: center; column-gap: ${size.colGap};
  min-height: ${size.row}; padding: ${space(0.5)} ${size.rowPadX}; border-radius: ${radius.sm}; min-width: 0;
  box-sizing: border-box; }
.mc-row[data-tall=true] { min-height: ${size.rowTall}; }
.mc-row[data-reserve-control=true] { grid-template-columns: ${reservedColumns}; }
.mc-row:hover, .mc-row[data-hot=true] { background: ${color.layer1}; }
.mc-row[data-tone=failed] { background: ${color.dangerBg}; }
.mc-row[data-tone=pending] { opacity: 0.5; pointer-events: none; }
.mc-row[data-tone=covered] .mc-row-title, .mc-row[data-tone=muted] .mc-row-title { color: ${color.faint}; }
.mc-row[data-head=true] { min-height: ${space(6)}; color: ${color.faint}; font-size: ${font.small}; }
.mc-row[data-head=true]:hover { background: none; }
.mc-row-cell { display: flex; align-items: center; justify-content: center; min-width: 0; }
.mc-row-main { display: flex; flex-direction: column; justify-content: center; min-width: 0; }
.mc-row-title { display: flex; align-items: center; gap: ${space(1.5)}; min-width: 0; }
.mc-row-end { display: flex; align-items: center; justify-content: flex-end; gap: ${space(2)}; min-width: 0;
  white-space: nowrap; }
.mc-row-why { color: ${color.danger}; font-size: ${font.small}; padding: 0 ${size.rowPadX} ${space(1.5)} ${titleX}; }
.mc-hit { display: inline-flex; align-items: center; gap: ${space(1.5)}; min-width: 0; border: 0; padding: 0;
  margin: 0; background: none; color: inherit; font: inherit; cursor: pointer; text-align: left; }
.mc-hit:focus-visible { outline: ${size.focusRing} solid ${color.focus}; outline-offset: ${size.hairline}; }
.mc-chevron { display: inline-flex; color: ${color.faint}; transition: transform ${motion.quick}; }
.mc-chevron[data-open=true] { transform: rotate(90deg); }
@media (prefers-reduced-motion: reduce) { .mc-chevron { transition: none; } }
`;

const tree = `
.mc-tree { list-style: none; margin: 0; padding: 0; min-width: 0; }
.mc-tree-item { position: relative; min-width: 0; }
.mc-tree .mc-tree { padding-left: ${size.indent}; }
.mc-tree .mc-tree > .mc-tree-item::before { content: ""; position: absolute; left: ${lineX}; top: 0; bottom: 0;
  border-left: ${size.hairline} solid ${color.line}; }
.mc-tree .mc-tree > .mc-tree-item:last-child::before { bottom: auto; height: calc(${size.row} / 2); }
.mc-tree .mc-tree > .mc-tree-item::after { content: ""; position: absolute; left: ${lineX}; top: calc(${size.row} / 2);
  width: calc(${size.indent} - ${size.colChevron} / 2 - ${space(0.5)}); border-top: ${size.hairline} solid ${color.line}; }
.mc-roots > .mc-tree-item + .mc-tree-item { border-top: ${size.hairline} solid ${color.line}; }
.mc-expansion { display: flex; flex-direction: column; gap: ${space(2)}; min-width: 0; padding: ${space(1)} 0 ${space(3)}; }
.mc-note { padding: 0 ${size.rowPadX} 0 ${titleX}; }
`;

export const rowCss = row + tree;
