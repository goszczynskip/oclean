import { barCss } from "./css/bar.ts";
import { baseCss } from "./css/base.ts";
import { controlsCss } from "./css/controls.ts";
import { panelCss } from "./css/panel.ts";
import { rowCss } from "./css/row.ts";

export const uiCss = baseCss + rowCss + controlsCss + barCss + panelCss;
