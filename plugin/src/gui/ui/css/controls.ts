import type { PrState } from "../../disk/contract.ts";
import { color, font, motion, prColor, radius, size, space } from "../tokens.ts";

const focus = `outline: ${size.focusRing} solid ${color.focus}; outline-offset: ${size.hairline};`;

const checkbox = `
.mc-check { flex: none; display: inline-flex; align-items: center; justify-content: center; width: ${size.checkbox};
  height: ${size.checkbox}; padding: 0; border-radius: ${radius.sm}; cursor: pointer; color: ${color.bg};
  border: ${size.hairline} solid ${color.lineStrong}; background: ${color.bg}; box-sizing: border-box; }
.mc-check[aria-checked=true], .mc-check[aria-checked=mixed] { background: ${color.text}; border-color: ${color.text}; }
.mc-check:disabled { opacity: 0.5; cursor: default; }
.mc-check:focus-visible { ${focus} }
`;

const segmented = `
.mc-segmented { display: inline-flex; align-items: center; gap: ${size.hairline}; padding: ${size.hairline};
  border-radius: ${radius.sm}; background: ${color.layer2}; }
.mc-segmented[data-mixed=true] { box-shadow: 0 0 0 ${size.hairline} ${color.lineStrong};
  background: repeating-linear-gradient(135deg, ${color.layer2} 0 ${size.hatch}, ${color.layer1} ${size.hatch} calc(2 * ${size.hatch})); }
.mc-option { display: inline-flex; align-items: center; justify-content: center; gap: ${space(1)};
  min-width: ${size.option}; height: ${size.control}; padding: 0 ${space(2)}; box-sizing: border-box;
  border: 0; border-radius: ${radius.sm}; background: none; cursor: pointer; white-space: nowrap;
  font: inherit; font-size: ${font.small}; color: ${color.muted}; }
.mc-option[aria-checked=true] { background: ${color.bg}; color: ${color.text};
  box-shadow: 0 0 0 ${size.hairline} ${color.lineStrong}; }
.mc-option[data-whole=true] { color: ${color.danger}; }
.mc-option[data-whole=true][aria-checked=true] { box-shadow: 0 0 0 ${size.hairline} ${color.dangerLine}; }
.mc-option:disabled { opacity: 0.4; cursor: default; }
.mc-option:focus-visible { ${focus} }
.mc-mixed { color: ${color.muted}; padding: 0 ${space(1)}; font-size: ${font.small}; }
`;

const prTones = (Object.keys(prColor) as ReadonlyArray<PrState>)
  .map((state) => `.mc-pr[data-state=${state}] { color: ${prColor[state]}; }`)
  .join("\n");

const marks = `
.mc-mark { display: inline-flex; flex: none; color: ${color.muted}; }
.mc-mark[data-tone=caution] { color: ${color.caution}; }
.mc-mark[data-tone=danger] { color: ${color.danger}; }
.mc-pr { display: inline-flex; align-items: center; gap: ${space(0.5)}; font-size: ${font.small};
  font-variant-numeric: tabular-nums; white-space: nowrap; }
${prTones}
.mc-dirty { color: ${color.warning}; font-size: ${font.tiny}; }
.mc-badge { display: inline-flex; align-items: center; padding: 0 ${space(1.5)}; border-radius: ${radius.sm};
  font-size: ${font.small}; white-space: nowrap; color: ${color.muted}; border: ${size.hairline} solid ${color.line}; }
.mc-badge[data-tone=warning] { color: ${color.warning}; border-color: ${color.warningLine}; background: ${color.warningBg}; }
.mc-appicon { width: ${size.appIcon}; height: ${size.appIcon}; flex: none; border-radius: ${space(1)}; }
.mc-appicon-blank { background: ${color.line}; }
.mc-dot { flex: none; width: ${size.dot}; height: ${size.dot}; border-radius: ${radius.round}; background: var(--mc-color); }
.mc-dot[data-active=true] { animation: mc-ring ${motion.pulse}; }
.mc-dot[data-muted=true] { opacity: 0.6; }
@keyframes mc-ring { 0% { box-shadow: 0 0 0 0 var(--mc-color); }
  70% { box-shadow: 0 0 0 ${space(1.5)} transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
@media (prefers-reduced-motion: reduce) { .mc-dot[data-active=true] { animation: none;
  outline: ${size.stroke} solid var(--mc-color); outline-offset: ${size.stroke}; } }
`;

const tip = `
.mc-q { flex: none; width: ${size.infoTip}; height: ${size.infoTip}; border-radius: ${radius.round}; padding: 0;
  border: ${size.hairline} solid ${color.lineStrong}; background: none; color: ${color.faint};
  font-size: ${font.tiny}; line-height: calc(${size.infoTip} - 2 * ${size.hairline}); cursor: help; }
.mc-q:hover, .mc-q[aria-expanded=true] { color: ${color.text}; border-color: ${color.muted}; }
.mc-q:focus-visible { ${focus} }
.mc-q[data-glyph=icon] { display: inline-flex; align-items: center; justify-content: center; border-color: transparent;
  color: ${color.muted}; }
.mc-tip { position: fixed; z-index: 50; padding: ${space(2)} ${space(2.5)}; border-radius: ${radius.md};
  background: ${color.layer2}; border: ${size.hairline} solid ${color.lineStrong}; box-shadow: ${color.floating};
  font-size: ${font.small}; line-height: 1.4; white-space: normal; font-weight: normal; color: ${color.text};
  pointer-events: none; }
.mc-tip-rows { display: grid; grid-template-columns: ${size.tipLabel} minmax(0, 1fr); gap: ${space(0.75)} ${space(2.5)}; margin: 0; }
.mc-tip-label { color: ${color.faint}; }
.mc-tip-value { margin: 0; overflow-wrap: anywhere; }
`;

const figure = `
.mc-figure { display: flex; flex-direction: column; align-items: flex-end; width: 100%; min-width: 0; }
.mc-figure[data-small=true] { font-size: ${font.small}; }
.mc-meter { display: block; width: 100%; height: ${size.meter}; margin: ${space(0.75)} 0 ${space(0.5)}; border-radius: ${size.rail};
  background: ${color.layer3}; overflow: hidden; }
.mc-meter-fill { display: block; height: 100%; background: ${color.muted}; transition: width ${motion.meter}; }
.mc-figure-sub { font-size: ${font.tiny}; color: ${color.faint}; }
`;

const placeholder = `
.mc-placeholder-slot { display: inline-flex; align-items: center; height: ${size.textLine}; vertical-align: top; max-width: 100%; }
.mc-placeholder { display: block; height: ${size.placeholder}; max-width: 100%; border-radius: ${size.rail}; background: ${color.layer3}; }
.mc-placeholder[data-width=word] { width: ${size.placeholderWord}; }
.mc-placeholder[data-width=figure] { width: ${size.placeholderFigure}; }
.mc-placeholder[data-width=label] { width: ${size.placeholderLabel}; }
.mc-placeholder[data-width=line] { width: 100%; }
.mc-placeholder-slot:has([data-width=line]) { width: 100%; }
.mc-placeholder-control { display: block; height: ${size.control}; width: ${size.placeholderControl}; border-radius: ${radius.md}; background: ${color.layer2}; }
.mc-spinner { display: inline-flex; align-items: center; justify-content: center; flex: none; width: ${size.colIcon}; height: ${size.colIcon}; }
.mc-placeholder-rows { display: flex; flex-direction: column; }
.mc-placeholder-row { display: flex; align-items: center; min-height: ${size.row}; }
`;

export const controlsCss = checkbox + segmented + marks + tip + figure + placeholder;
