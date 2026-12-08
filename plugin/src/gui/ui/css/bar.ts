import type { StepCategory } from "../../../rpc.ts";
import { categoryColor, color, motion, radius, size } from "../tokens.ts";

const hatch = (colour: string, gap: string) =>
  `repeating-linear-gradient(135deg, ${colour} 0 ${size.hatchLine}, transparent ${size.hatchLine} ${gap})`;

const palette = (Object.keys(categoryColor) as ReadonlyArray<StepCategory>)
  .map((category) => `[data-category=${category}] { --mc-color: ${categoryColor[category]}; }`)
  .join("\n");

const bar = `
${palette}
[data-category=Purgeable] { --mc-color: ${color.faint}; }
.mc-track { display: flex; height: ${size.bar}; border-radius: ${radius.sm}; overflow: hidden; background: ${color.layer3}; }
.mc-seg { position: relative; flex: none; height: 100%; background: var(--mc-color); transition: opacity ${motion.quick}; }
.mc-seg + .mc-seg { border-left: ${size.hairline} solid ${color.bg}; }
.mc-seg[data-kind=used] { background: ${color.muted}; }
.mc-seg[data-kind=muted] { opacity: 0.45; }
.mc-seg[data-kind=purgeable] { background: ${hatch(color.faint, size.hatchWide)}; }
.mc-seg[data-kind=free] { background: transparent; }
.mc-seg[data-hover=cold] { opacity: 0.3; }
.mc-seg[data-hover=hot] { box-shadow: inset 0 0 0 ${size.stroke} ${color.text}; }
.mc-seg-part { position: absolute; right: 0; top: 0; bottom: 0; background: ${hatch(color.hatch, size.hatch)}; }
.mc-dot[data-category=Purgeable] { background: ${hatch(color.faint, size.hatch)}; box-shadow: inset 0 0 0 ${size.hairline} ${color.faint}; }
@media (prefers-reduced-motion: reduce) { .mc-seg { transition: none; } }
`;

export const barCss = bar;
