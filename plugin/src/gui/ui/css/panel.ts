import { color, font, radius, size, space } from "../tokens.ts";

// The frame's side padding: narrower on a phone.
const panelX = `var(--mc-panel-x, ${space(4)})`;

const frame = `
.mc-panel { display: flex; flex-direction: column; height: 100%; min-width: 0; overflow: hidden;
  font-size: ${font.base}; color: ${color.text}; background: ${color.bg}; }
.mc-head { flex: none; display: flex; flex-direction: column; gap: ${space(2)}; padding: ${space(3)} ${panelX};
  border-bottom: ${size.hairline} solid ${color.line}; background: ${color.bg}; }
.mc-panel[data-reserve=true] .mc-head { padding-right: ${space(10)}; }
.mc-body { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: ${space(3)};
  padding: ${space(3)} ${panelX}; }
.mc-dock { flex: none; display: flex; flex-direction: column; min-width: 0;
  border-top: ${size.hairline} solid ${color.line}; background: ${color.layer1}; }
.mc-foot { flex: none; display: flex; align-items: center; gap: ${space(2)}; padding: ${space(2)} ${panelX}; }
.mc-dock-line { padding: ${space(2)} ${panelX} 0; }
.mc-dock-progress { max-height: ${size.dockMax}; overflow-y: auto; padding: ${space(2)} ${panelX} 0; }
.mc-panel[data-compact=true] { --mc-panel-x: ${space(3)}; }
.mc-volume { flex: none; gap: ${space(1)}; }
`;

const boxes = `
.mc-card { display: flex; flex-direction: column; gap: ${space(2)}; padding: ${space(3)}; min-width: 0;
  border-radius: ${radius.md}; border: ${size.hairline} solid ${color.line}; background: ${color.layer1}; }
.mc-card[data-row=true] { flex-direction: row; align-items: center; padding: ${space(1.5)} ${space(3)}; }
.mc-card[data-sticky=true] { position: sticky; bottom: 0; }
.mc-card[data-tone=info] { border-color: ${color.infoLine}; background: ${color.infoBg}; }
.mc-card[data-tone=warning] { border-color: ${color.warningLine}; background: ${color.warningBg}; }
.mc-dock .mc-card { margin: ${space(2)} ${space(3)} 0; gap: ${space(1)}; }
.mc-toned[data-tone=muted] { color: ${color.muted}; }
.mc-toned[data-tone=success] { color: ${color.success}; }
.mc-toned[data-tone=danger] { color: ${color.danger}; }
.mc-toned[data-tone=warning] { color: ${color.warning}; }
.mc-toned[data-tone=info] { color: ${color.info}; }
`;

const strip = `
.mc-strip { display: flex; justify-content: flex-end; min-width: 0; padding: 0 ${space(3)}; }
.mc-strip-button { display: inline-flex; align-items: center; gap: ${space(1.5)}; min-width: 0; max-width: 100%;
  padding: ${space(0.5)} ${space(2)}; border: 0; border-radius: ${radius.sm}; background: none; cursor: pointer;
  font: inherit; font-size: ${font.small}; color: ${color.muted}; font-variant-numeric: tabular-nums; }
.mc-strip-button:hover { color: ${color.text}; background: ${color.layer2}; }
.mc-strip-button:focus-visible { outline: ${size.focusRing} solid ${color.focus}; }
`;

const stepper = `
.mc-stepper { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; min-width: 0; }
.mc-step { display: grid; grid-template-columns: ${space(4)} minmax(0, 1fr); column-gap: ${space(2)}; min-width: 0; }
.mc-rail { position: relative; display: flex; justify-content: center; }
.mc-rail-mark { display: flex; align-items: center; justify-content: center; width: ${space(4)}; height: ${space(7)}; }
.mc-rail-line { position: absolute; top: ${space(6)}; bottom: -${space(1)}; width: ${size.rail}; left: calc(50% - ${size.rail} / 2);
  background: ${color.line}; }
.mc-rail-line[data-filled=true] { background: ${color.success}; }
.mc-step-dot { width: ${space(2)}; height: ${space(2)}; border-radius: ${radius.round}; box-sizing: border-box;
  border: ${size.stroke} solid ${color.faint}; }
.mc-step-dot[data-running=true] { border-color: ${color.text}; background: ${color.text}; animation: mc-pulse 1.2s ease-in-out infinite; }
.mc-step-body { display: flex; flex-direction: column; min-width: 0; padding-bottom: ${space(1)}; }
.mc-step-head { display: flex; align-items: center; gap: ${space(2)}; min-height: ${space(7)}; min-width: 0; }
.mc-step-head > :first-child { flex: 1 1 0; min-width: 0; }
.mc-step-detail { flex: 0 1 auto; max-width: 70%; font-size: ${font.small}; color: ${color.muted}; font-variant-numeric: tabular-nums;
  text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mc-step-children { display: flex; flex-direction: column; padding-bottom: ${space(1)}; }
@keyframes mc-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(0.7); } }
@media (prefers-reduced-motion: reduce) { .mc-step-dot[data-running=true] { animation: none; } }
`;

// The settings page and the run's review use the app's own settings rows,
// denser; the time field of the schedule is narrow.
const settings = `
.mc-screen { display: flex; flex-direction: column; gap: ${space(3)}; padding: ${space(1)} 0; }
.mc-dense { --settings-list-row-padding: ${space(1)}; }
.mc-dense [data-component=settings-row] { flex-wrap: nowrap; }
.mc-dense [data-slot=settings-row-control] { width: auto; flex-shrink: 0; display: flex; align-items: center; gap: ${space(1)}; }
.mc-schedule [data-slot=settings-row-control] [data-component=text-input-v2] { width: ${space(18)}; }
.mc-meta { color: ${color.muted}; font-size: ${font.small}; white-space: nowrap; }
.mc-bullets { margin: 0; padding-left: ${space(4.5)}; display: flex; flex-direction: column; gap: ${space(0.5)}; }
`;

// The bottom bar and the box over it (disk/DockBar.tsx, disk/Annex.tsx): the bar keeps its height
// in every state; the annex is neutral, a thin warning edge marks it.
const dock = `
.mc-bar { height: ${size.dockBar}; box-sizing: border-box; padding-top: 0; padding-bottom: 0; white-space: nowrap; }
.mc-bar-label { display: block; min-width: 0; max-width: ${space(64)}; overflow: hidden; text-overflow: ellipsis; }
.mc-annex { display: flex; flex-direction: column; gap: ${space(1.5)}; min-width: 0; margin: ${space(2)} ${space(3)} 0;
  padding: ${space(2)} ${space(3)}; border-radius: ${radius.md}; border: ${size.hairline} solid ${color.line};
  border-left: ${size.annexEdge} solid ${color.warning}; background: ${color.bg}; }
.mc-annex-apps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; min-width: 0;
  max-height: ${size.annexApps}; overflow-y: auto; }
.mc-annex-app { display: grid; grid-template-columns: ${size.appIcon} minmax(0, 1fr) ${size.annexSlot};
  column-gap: ${space(2)}; align-items: center; height: ${size.row}; }
.mc-annex-app + .mc-annex-app { border-top: ${size.hairline} solid ${color.line}; }
.mc-annex-slot { display: flex; align-items: center; justify-content: flex-end; gap: ${space(1.5)};
  font-size: ${font.small}; white-space: nowrap; }
`;

export const panelCss = frame + boxes + strip + stepper + settings + dock;
