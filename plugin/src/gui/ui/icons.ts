// Drawn on the app's 16px grid in currentColor, without ids; reduced motion holds the first frame.
import { glyph } from "./tokens.ts";

const body =
  '<rect x="1.5" y="3.5" width="13" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.2"/>' +
  '<circle cx="12" cy="10.25" r="0.75" fill="currentColor"/>';

const driveSvg = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${body}${inner}</svg>`;

// The bar's width at each level: under 50 %, 50–70, 70–85, 85–95, over 95 %.
const LEVEL_WIDTHS = [2, 4, 6, 7.5, 9] as const;

const bar = (width: number) =>
  `<rect x="3.5" y="5.75" width="${width}" height="2.5" rx="0.75" fill="currentColor"/>`;

const sweeping =
  '<rect x="3.5" y="5.75" width="2" height="2.5" rx="0.75" fill="currentColor">' +
  '<animate attributeName="width" values="2;9;2" dur="1.6s" repeatCount="indefinite"/></rect>';

const diskIcons = {
  disk0: driveSvg(bar(LEVEL_WIDTHS[0])),
  disk1: driveSvg(bar(LEVEL_WIDTHS[1])),
  disk2: driveSvg(bar(LEVEL_WIDTHS[2])),
  disk3: driveSvg(bar(LEVEL_WIDTHS[3])),
  disk4: driveSvg(bar(LEVEL_WIDTHS[4])),
  diskEmpty: driveSvg(""),
  diskMeasuring: driveSvg(sweeping),
};

export type DiskIcon = keyof typeof diskIcons;

const svg = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${inner}</svg>`;

const fill = (d: string) => `<path fill="currentColor" d="${d}"/>`;

const stroke = 'fill="none" stroke="currentColor" stroke-width="1.2"';

const otherIcons = {
  database: svg(
    `<ellipse cx="8" cy="4" rx="5" ry="2" ${stroke}/>` +
      `<path d="M3 4v8c0 1.1 2.24 2 5 2s5-.9 5-2V4" ${stroke}/>` +
      `<path d="M3 8c0 1.1 2.24 2 5 2s5-.9 5-2" ${stroke}/>`,
  ),
  pause: svg(
    '<rect x="4" y="3" width="2.5" height="10" rx="0.75" fill="currentColor"/>' +
      '<rect x="9.5" y="3" width="2.5" height="10" rx="0.75" fill="currentColor"/>',
  ),
  play: svg(
    '<path d="M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5z" fill="currentColor"/>',
  ),
  // GitHub's octicons (MIT): a branch, and a pull request open, merged,
  // closed and draft; coloured by the row (currentColor).
  gitBranch: svg(
    fill(
      "M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z",
    ),
  ),
  prOpen: svg(
    fill(
      "M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z",
    ),
  ),
  prMerged: svg(
    fill(
      "M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z",
    ),
  ),
  prClosed: svg(
    fill(
      "M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 12.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 3.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm9.5 7.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z",
    ),
  ),
  prDraft: svg(
    fill(
      "M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 14a2.25 2.25 0 1 1 0-4.5 2.25 2.25 0 0 1 0 4.5ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM14 7.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0-4.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z",
    ),
  ),
  // Kept: never removed.
  lock: svg(
    `<rect x="3.5" y="7" width="9" height="6.5" rx="1.5" ${stroke}/>` +
      `<path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" ${stroke}/>`,
  ),
  // A risk: one small triangle, orange or red by the row.
  risk: svg(
    '<path d="M8 2l6.5 11.5h-13z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<path d="M8 6.5v3M8 11.3v.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  ),
};

export const icons = { ...diskIcons, ...otherIcons };

// A rounded tile with an "A", for an app whose icon is not known: an image
// (an <img> src), so its colours are written into it.
export const GENERIC_APP =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
      `<rect x="3" y="3" width="26" height="26" rx="7" fill="${glyph.tile}" stroke="${glyph.edge}"/>` +
      `<path d="M11 22l5-11 5 11M12.8 18h6.4" stroke="${glyph.ink}" stroke-width="1.7" fill="none" ` +
      'stroke-linecap="round" stroke-linejoin="round"/></svg>',
  );
