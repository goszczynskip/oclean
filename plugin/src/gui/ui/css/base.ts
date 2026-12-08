import { color, font, space } from "../tokens.ts";

export const baseCss = `
.mc-line { display: flex; align-items: center; gap: ${space(2)}; min-width: 0; }
.mc-line-wrap { flex-wrap: wrap; }
.mc-stack { display: flex; flex-direction: column; gap: ${space(2)}; min-width: 0; }
.mc-tight { gap: 0; }
.mc-loose { gap: ${space(4)}; }
.mc-start { align-items: flex-start; }
.mc-grow { flex: 1; min-width: 0; }
.mc-actions { display: flex; gap: ${space(2)}; justify-content: flex-end; align-items: center; flex-wrap: wrap; }
.mc-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mc-wrap { min-width: 0; overflow-wrap: anywhere; }
.mc-num { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.mc-end { text-align: right; }
.mc-small { font-size: ${font.small}; }
.mc-strong { font-weight: ${font.medium}; }
.mc-mono { font-family: ${font.mono}; font-size: ${font.small}; }
.mc-muted { color: ${color.muted}; }
.mc-faint { color: ${color.faint}; }
.mc-danger { color: ${color.danger}; }
.mc-success { color: ${color.success}; }
`;
