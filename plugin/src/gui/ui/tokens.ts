// The only place a colour, size or duration literal may appear (tests/plugin-ui-guard.test.ts).
// Colours are the host theme's CSS variables, so the plugin follows light and dark themes; sizes are
// multiples of the host's --spacing (4 px).
import type { StepCategory } from "../../rpc.ts";
import type { PrState } from "../disk/contract.ts";

const v2 = (name: string) => `var(--v2-${name})`;

export const color = {
  text: v2("text-text-base"),
  muted: v2("text-text-muted"),
  faint: v2("text-text-faint"),
  link: v2("text-text-accent"),
  bg: v2("background-bg-base"),
  layer1: v2("background-bg-layer-01"),
  layer2: v2("background-bg-layer-02"),
  layer3: v2("background-bg-layer-03"),
  line: v2("border-border-muted"),
  lineBase: v2("border-border-base"),
  lineStrong: v2("border-border-strong"),
  focus: v2("border-border-focus"),
  danger: v2("state-fg-danger"),
  dangerBg: v2("state-bg-danger"),
  dangerLine: v2("state-border-danger"),
  warning: v2("state-fg-warning"),
  warningBg: v2("state-bg-warning"),
  warningLine: v2("state-border-warning"),
  info: v2("state-fg-info"),
  infoBg: v2("state-bg-info"),
  infoLine: v2("state-border-info"),
  success: v2("state-fg-success"),
  // A Medium risk's mark: between the muted text and danger.
  caution: v2("orange-500"),
  // What is selected of a bar segment, hatched over its colour.
  hatch: v2("alpha-light-80"),
  // A floating surface's shadow (the tooltip).
  floating: v2("elevation-floating"),
} as const;

// Each category's colour, as the bar and the rows' dots show it.
export const categoryColor: Record<StepCategory, string> = {
  Apps: v2("blue-700"),
  Repos: v2("purple-700"),
  Worktrees: v2("pink-700"),
  Artifacts: v2("orange-700"),
  Caches: v2("green-700"),
  Docker: v2("cyan-700"),
  Simulators: v2("red-700"),
  DevTools: v2("blue-500"),
  Packages: v2("green-500"),
  Runtimes: v2("orange-500"),
  Models: v2("purple-500"),
  Archives: v2("pink-500"),
  Cloud: v2("cyan-500"),
  AppleData: v2("red-500"),
  Homebrew: v2("orange-300"),
  DevToolData: v2("blue-300"),
  Downloads: v2("green-300"),
  Unknown: v2("grey-500"),
  System: v2("grey-700"),
};

// GitHub's colours for a pull request's state (Primer, dark).
export const prColor: Record<PrState, string> = {
  open: "#3fb950",
  merged: "#a371f7",
  closed: "#f85149",
  draft: "#8b949e",
};

// The generic app tile (ui/icons.ts) is an image, out of the theme's reach:
// its colours are fixed, a dark grey tile with a light "A".
export const glyph = {
  tile: "#333",
  edge: "#555",
  ink: "#aaa",
} as const;

// n steps of the host's spacing (4 px each).
export const space = (n: number) => `calc(var(--spacing, 0.25rem) * ${n})`;

export const radius = {
  sm: "var(--radius-sm)",
  md: "var(--radius-md)",
  round: "50%",
} as const;

export const font = {
  base: "var(--font-size-base)",
  small: "var(--font-size-small)",
  tiny: "var(--font-size-x-small)",
  large: "var(--font-size-large)",
  medium: "var(--font-weight-medium)",
  mono: "var(--font-family-mono, monospace)",
} as const;

// The fixed sizes of the GUI's parts.
export const size = {
  // A tree or list row: one line, or a title with a line under it.
  row: space(9),
  rowTall: space(12),
  // The columns every row shares, so they line up at every depth.
  colChevron: space(4),
  colCheck: space(4),
  colIcon: space(5),
  colAction: space(16),
  colFigure: space(28),
  colGap: space(2),
  rowPadX: space(2),
  // One level of the tree: a child's chevron sits under its parent's checkbox.
  indent: space(6),
  // A control in a row: a segmented control's height and an option's least width.
  control: space(5.5),
  // A category row's control column (its depth presets), reserved from the
  // first frame so the presets arriving never narrow the title; as wide as
  // the widest set (None · Safe · Merged & idle · Remove repo).
  colPresets: space(80),
  placeholderControl: space(32),
  option: space(13),
  checkbox: space(4),
  dot: space(2),
  appIcon: space(5),
  meter: "3px",
  bar: space(2),
  infoTip: "15px",
  tipLabel: space(28),
  hairline: "1px",
  // A ring or an outline drawn around a dot, a pulse, a hovered segment.
  stroke: "1.5px",
  // The stepper's rail; a meter's corners.
  rail: "2px",
  focusRing: "2px",
  // A hatch's stripes: 2 px lines this far apart.
  hatchLine: "2px",
  hatch: "4px",
  hatchWide: "5px",
  // The cleaning's progress over the bar: at most this much of the window.
  dockMax: "40vh",
  // The bottom bar: one height in every state (dockBarModel.ts), so nothing over it moves.
  dockBar: space(12),
  // The apps to close, at most about five rows before the list scrolls.
  annexApps: space(50),
  // An app's status slot: as wide as its widest words ("Waiting for you"), so a row never moves.
  annexSlot: space(32),
  // The edge that marks the annex as asking.
  annexEdge: "2px",
  // A missing value's bar (ui/Placeholder.tsx): as tall as small text, as
  // wide as what will fill it.
  placeholder: "0.75em",
  // One line of the text around it.
  textLine: "1lh",
  placeholderWord: space(10),
  placeholderFigure: space(18),
  placeholderLabel: space(28),
  // An element this near the screen counts as on it (visibility.ts).
  nearScreen: "200px",
} as const;

export const motion = {
  quick: "120ms ease",
  meter: "200ms linear",
  pulse: "1.4s ease-out infinite",
} as const;
