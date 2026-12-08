// An app's own ~/Library/Caches/<bundle id> and the Chromium caches in its Application Support need
// no rule (appFootprint finds them); these name what neither finds, or what an app on the
// protection list keeps out of generic sweeps.
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12. Paths, guards and regeneration semantics come
// from Mole's lib/clean/*.sh; the format and the selection are ours.
import type { PathRule } from "../rule.ts";
import { browserRules } from "./apps-browsers.ts";
import { anyOf, appRules } from "./apps-build.ts";
import { app } from "./build.ts";

const support = "~/Library/Application Support";
const teams = `${support}/Microsoft/Teams`;
const code = `${support}/Code`;
const claude = `${support}/Claude`;
const steam = `${support}/Steam`;

// VS Code's logs and both editors' extension downloads are devToolData's
// (rules/devToolData.ts).
const editors: ReadonlyArray<PathRule> = [
  ...appRules(app("com.microsoft.VSCode", "Visual Studio Code"), [
    ["vscode-cache", `${code}/Cache`, "app_caches.sh:624"],
    ["vscode-cached-data", `${code}/CachedData`, "app_caches.sh:627"],
    ["vscode-webview-cache", `${code}/WebStorage/*/CacheStorage`, "app_caches.sh:628"],
  ]),
  ...appRules(app("dev.zed.Zed", "Zed"), [
    ["zed-cache", "~/Library/Caches/Zed", "app_caches.sh:630"],
    ["zed-npm-cache", `${support}/Zed/node/cache`, "app_caches.sh:633"],
    ["zed-logs", "~/Library/Logs/Zed", "app_caches.sh:635", "Logs"],
  ]),
];

const communication: ReadonlyArray<PathRule> = [
  ...appRules(app("com.tinyspeck.slackmacgap", "Slack"), [
    ["slack-cache", `${support}/Slack/Cache`, "app_caches.sh:1112"],
  ]),
  ...appRules(app("com.hnc.Discord", "Discord"), [
    ["discord-cache", `${support}/discord/Cache`, "app_caches.sh:1107"],
  ]),
  // Classic Teams; the new one (com.microsoft.teams2) keeps its cache by bundle id.
  ...appRules(app("com.microsoft.teams", "Microsoft Teams classic"), [
    ["teams-classic-cache", `${teams}/Cache`, "app_caches.sh:1132"],
    ["teams-classic-app-cache", `${teams}/Application Cache`, "app_caches.sh:1133"],
    ["teams-classic-code-cache", `${teams}/Code Cache`, "app_caches.sh:1134"],
    ["teams-classic-gpu-cache", `${teams}/GPUCache`, "app_caches.sh:1135"],
    ["teams-classic-logs", `${teams}/logs`, "app_caches.sh:1136", "Logs"],
  ]),
  ...appRules(app("notion.id", "Notion"), [
    [
      "notion-service-worker",
      `${support}/Notion/Partitions/*/Service Worker/CacheStorage`,
      "app_caches.sh:839",
      "Cache",
      "Redownloaded",
    ],
  ]),
];

const aiApps: ReadonlyArray<PathRule> = appRules(app("com.anthropic.claudefordesktop", "Claude"), [
  ["claude-desktop-cache", `${claude}/Cache`, "dev.sh:6310"],
  ["claude-desktop-code-cache", `${claude}/Code Cache`, "dev.sh:6311"],
  ["claude-desktop-gpu-cache", `${claude}/GPUCache`, "dev.sh:6312"],
  ["claude-desktop-dawn-cache", `${claude}/DawnGraphiteCache`, "dev.sh:6313"],
  ["claude-desktop-webgpu-cache", `${claude}/DawnWebGPUCache`, "dev.sh:6314"],
  ["claude-desktop-logs", "~/Library/Logs/Claude", "app_caches.sh:1154", "Logs"],
]);

const creative: ReadonlyArray<PathRule> = [
  // Shared by Adobe's apps; claimed for Creative Cloud, else the first one installed.
  ...appRules(
    anyOf(
      "Adobe",
      "com.adobe.acc.AdobeCreativeCloud",
      "com.adobe.PremierePro.25",
      "com.adobe.PremierePro.24",
      "com.adobe.AfterEffects",
      "com.adobe.Photoshop",
    ),
    [
      ["adobe-cache", "~/Library/Caches/Adobe", "app_caches.sh:1192"],
      ["adobe-media-cache", `${support}/Adobe/Common/Media Cache Files`, "app_caches.sh:1200"],
    ],
  ),
];

const games: ReadonlyArray<PathRule> = appRules(app("com.valvesoftware.steam", "Steam"), [
  ["steam-web-cache", `${steam}/htmlcache`, "app_caches.sh:2108"],
  ["steam-app-cache", `${steam}/appcache`, "app_caches.sh:2109"],
  ["steam-depot-cache", `${steam}/depotcache`, "app_caches.sh:2110", "Cache", "Redownloaded"],
  ["steam-shader-cache", `${steam}/steamapps/shadercache`, "app_caches.sh:2111"],
  ["steam-logs", `${steam}/logs`, "app_caches.sh:2112", "Logs"],
]);

export const appsRules: ReadonlyArray<PathRule> = [
  ...browserRules,
  ...editors,
  ...communication,
  ...aiApps,
  ...creative,
  ...games,
];
